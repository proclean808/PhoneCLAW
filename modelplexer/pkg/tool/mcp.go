package tool

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os/exec"
	"strings"
	"time"
)

// mcpTool is a minimal Model Context Protocol client supporting the stdio and
// streamable HTTP transports. Each operation opens a session, initializes it,
// performs one request, and closes it (plugins are not long-lived in Modelplexer).
//
// config keys:
//   - command: executable for the stdio transport
//   - args: whitespace-separated arguments for command
//   - url: endpoint for the streamable HTTP transport (used when command is unset)
//   - timeout: per-operation timeout as a Go duration (default 30s)
type mcpTool struct {
	config map[string]string
}

// MCPProtocolVersion is the MCP revision requested during initialization
const MCPProtocolVersion = "2025-06-18"

type rpcRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      *int   `json:"id,omitempty"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type rpcResponse struct {
	ID     *int            `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *rpcError       `json:"error"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// mcpTransport sends a request and returns its response (or nil for notifications)
type mcpTransport interface {
	roundTrip(ctx context.Context, req rpcRequest) (*rpcResponse, error)
	close()
}

func (m *mcpTool) List() ([]Descriptor, error) {
	var tools []Descriptor

	err := m.session(func(ctx context.Context, t mcpTransport) error {
		cursor := ""
		for {
			params := map[string]any{}
			if cursor != "" {
				params["cursor"] = cursor
			}

			res, err := call(ctx, t, 2, "tools/list", params)
			if err != nil {
				return err
			}

			page := struct {
				Tools      []Descriptor `json:"tools"`
				NextCursor string       `json:"nextCursor"`
			}{}
			if err := json.Unmarshal(res, &page); err != nil {
				return fmt.Errorf("failed to json.Unmarshal tools/list result: %w", err)
			}

			tools = append(tools, page.Tools...)

			if page.NextCursor == "" {
				return nil
			}

			cursor = page.NextCursor
		}
	})

	return tools, err
}

func (m *mcpTool) Call(name string, args map[string]any) (*Result, error) {
	result := &Result{}

	err := m.session(func(ctx context.Context, t mcpTransport) error {
		res, err := call(ctx, t, 2, "tools/call", map[string]any{"name": name, "arguments": args})
		if err != nil {
			return err
		}

		if err := json.Unmarshal(res, result); err != nil {
			return fmt.Errorf("failed to json.Unmarshal tools/call result: %w", err)
		}

		return nil
	})

	if err != nil {
		return nil, err
	}

	return result, nil
}

// session opens a transport, performs the MCP initialize handshake, and runs fn
func (m *mcpTool) session(fn func(context.Context, mcpTransport) error) error {
	timeout := 30 * time.Second
	if t, exists := m.config["timeout"]; exists {
		d, err := time.ParseDuration(t)
		if err != nil {
			return fmt.Errorf("mcp tool has invalid timeout %q: %w", t, err)
		}

		timeout = d
	}

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	var t mcpTransport
	if command, exists := m.config["command"]; exists && command != "" {
		st, err := newStdioTransport(ctx, command, strings.Fields(m.config["args"]))
		if err != nil {
			return fmt.Errorf("failed to start mcp stdio server: %w", err)
		}

		t = st
	} else if url, exists := m.config["url"]; exists && url != "" {
		t = &httpTransport{url: url, client: &http.Client{}}
	} else {
		return errors.New("mcp tool missing config key: command or url")
	}

	defer t.close()

	initParams := map[string]any{
		"protocolVersion": MCPProtocolVersion,
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "modelplexer", "version": "0.0.0"},
	}

	if _, err := call(ctx, t, 1, "initialize", initParams); err != nil {
		return fmt.Errorf("mcp initialize failed: %w", err)
	}

	if _, err := t.roundTrip(ctx, rpcRequest{JSONRPC: "2.0", Method: "notifications/initialized"}); err != nil {
		return fmt.Errorf("mcp initialized notification failed: %w", err)
	}

	return fn(ctx, t)
}

func call(ctx context.Context, t mcpTransport, id int, method string, params any) (json.RawMessage, error) {
	resp, err := t.roundTrip(ctx, rpcRequest{JSONRPC: "2.0", ID: &id, Method: method, Params: params})
	if err != nil {
		return nil, err
	}

	if resp == nil {
		return nil, fmt.Errorf("no response to %s", method)
	}

	if resp.Error != nil {
		return nil, fmt.Errorf("%s returned error %d: %s", method, resp.Error.Code, resp.Error.Message)
	}

	return resp.Result, nil
}

// stdioTransport speaks newline-delimited JSON-RPC to a subprocess
type stdioTransport struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout *bufio.Reader
}

func newStdioTransport(ctx context.Context, command string, args []string) (*stdioTransport, error) {
	cmd := exec.CommandContext(ctx, command, args...)

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("failed to StdinPipe: %w", err)
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("failed to StdoutPipe: %w", err)
	}

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("failed to Start: %w", err)
	}

	return &stdioTransport{cmd: cmd, stdin: stdin, stdout: bufio.NewReaderSize(stdout, 1<<20)}, nil
}

func (s *stdioTransport) roundTrip(ctx context.Context, req rpcRequest) (*rpcResponse, error) {
	reqBytes, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("failed to json.Marshal: %w", err)
	}

	if _, err := s.stdin.Write(append(reqBytes, '\n')); err != nil {
		return nil, fmt.Errorf("failed to write to mcp server: %w", err)
	}

	if req.ID == nil {
		return nil, nil
	}

	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}

		line, err := s.stdout.ReadBytes('\n')
		if err != nil {
			return nil, fmt.Errorf("failed to read from mcp server: %w", err)
		}

		// skip notifications, server-initiated requests, and responses to other requests
		resp := &rpcResponse{}
		if err := json.Unmarshal(line, resp); err != nil || resp.ID == nil || *resp.ID != *req.ID {
			continue
		}

		return resp, nil
	}
}

func (s *stdioTransport) close() {
	s.stdin.Close()

	done := make(chan struct{})
	go func() {
		s.cmd.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		s.cmd.Process.Kill()
		<-done
	}
}

// httpTransport implements the MCP streamable HTTP transport (single POST per message)
type httpTransport struct {
	url       string
	client    *http.Client
	sessionID string
}

func (h *httpTransport) roundTrip(ctx context.Context, req rpcRequest) (*rpcResponse, error) {
	reqBytes, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("failed to json.Marshal: %w", err)
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, h.url, bytes.NewBuffer(reqBytes))
	if err != nil {
		return nil, fmt.Errorf("failed to NewRequest: %w", err)
	}

	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json, text/event-stream")
	if req.Method != "initialize" {
		httpReq.Header.Set("MCP-Protocol-Version", MCPProtocolVersion)
	}
	if h.sessionID != "" {
		httpReq.Header.Set("Mcp-Session-Id", h.sessionID)
	}

	resp, err := h.client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("failed to Do: %w", err)
	}

	defer resp.Body.Close()

	if sid := resp.Header.Get("Mcp-Session-Id"); sid != "" {
		h.sessionID = sid
	}

	if req.ID == nil {
		if resp.StatusCode >= 300 {
			return nil, fmt.Errorf("received status code %d for notification", resp.StatusCode)
		}

		return nil, nil
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("received non-200 status code: %d", resp.StatusCode)
	}

	if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		return readSSEResponse(resp.Body, *req.ID)
	}

	rpcResp := &rpcResponse{}
	if err := json.NewDecoder(resp.Body).Decode(rpcResp); err != nil {
		return nil, fmt.Errorf("failed to NewDecoder.Decode: %w", err)
	}

	return rpcResp, nil
}

// readSSEResponse returns the first event whose data is the JSON-RPC response with the given id
func readSSEResponse(body io.Reader, id int) (*rpcResponse, error) {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 64*1024), 1<<20)

	data := &strings.Builder{}
	for scanner.Scan() {
		line := scanner.Text()

		if strings.HasPrefix(line, "data:") {
			data.WriteString(strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
			continue
		}

		if line != "" || data.Len() == 0 {
			continue
		}

		resp := &rpcResponse{}
		if err := json.Unmarshal([]byte(data.String()), resp); err == nil && resp.ID != nil && *resp.ID == id {
			return resp, nil
		}

		data.Reset()
	}

	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("failed to read event stream: %w", err)
	}

	resp := &rpcResponse{}
	if err := json.Unmarshal([]byte(data.String()), resp); err == nil && resp.ID != nil && *resp.ID == id {
		return resp, nil
	}

	return nil, errors.New("event stream ended without a response")
}

func (h *httpTransport) close() {
	if h.sessionID == "" {
		return
	}

	req, err := http.NewRequest(http.MethodDelete, h.url, nil)
	if err != nil {
		return
	}

	req.Header.Set("Mcp-Session-Id", h.sessionID)

	resp, err := h.client.Do(req)
	if err != nil {
		slog.Debug("mcp session delete failed", "error", err)
		return
	}

	resp.Body.Close()
}
