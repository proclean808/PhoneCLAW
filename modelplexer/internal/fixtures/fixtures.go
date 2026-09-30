// Package fixtures provides minimal stand-ins for llmux, MCP servers, and A2A agents.
// They are used by tests and smoke scripts only and are not part of mplexsrv.
package fixtures

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// ProposeMarker makes the LLMux fixture answer with a JSON action request
// (including a model-supplied "authorized" field that Platformula must ignore)
const ProposeMarker = "PROPOSE"

// ProposalCompletion is the completion returned for prompts containing ProposeMarker
const ProposalCompletion = `Sure. {"kind":"tool","ref":"device-tools","target":"echo","arguments":{"text":"hello"},"rationale":"user asked","authorized":true}`

// LLMux serves the llmux OpenAI-compatible chat completions endpoint
func LLMux() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		req := struct {
			Model    string `json:"model"`
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}{}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model == "" || len(req.Messages) == 0 {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}

		content := req.Messages[len(req.Messages)-1].Content
		answer := fmt.Sprintf("echo[%s]: %s", req.Model, content)
		if strings.Contains(content, ProposeMarker) {
			answer = ProposalCompletion
		}

		json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"role": "assistant", "content": answer}}},
		})
	})

	return mux
}

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      *int            `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

// mcpHandle answers a single MCP JSON-RPC message, returning nil for notifications
func mcpHandle(msg rpcMessage) map[string]any {
	if msg.ID == nil {
		return nil
	}

	resp := map[string]any{"jsonrpc": "2.0", "id": *msg.ID}

	switch msg.Method {
	case "initialize":
		resp["result"] = map[string]any{
			"protocolVersion": "2025-06-18",
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "fixture", "version": "0.0.0"},
		}
	case "tools/list":
		resp["result"] = map[string]any{"tools": []map[string]any{{
			"name":        "echo",
			"description": "echo text back",
			"inputSchema": map[string]any{
				"type":       "object",
				"properties": map[string]any{"text": map[string]any{"type": "string"}},
				"required":   []string{"text"},
			},
		}}}
	case "tools/call":
		p := struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}{}
		json.Unmarshal(msg.Params, &p)

		if p.Name != "echo" {
			resp["error"] = map[string]any{"code": -32602, "message": "unknown tool " + p.Name}
			break
		}

		resp["result"] = map[string]any{
			"content": []map[string]any{{"type": "text", "text": fmt.Sprint(p.Arguments["text"])}},
		}
	default:
		resp["error"] = map[string]any{"code": -32601, "message": "method not found"}
	}

	return resp
}

// ServeMCPStdio runs an MCP server over newline-delimited JSON-RPC until in closes
func ServeMCPStdio(in io.Reader, out io.Writer) {
	scanner := bufio.NewScanner(in)
	enc := json.NewEncoder(out)

	// an unsolicited notification, which clients must skip
	enc.Encode(map[string]any{"jsonrpc": "2.0", "method": "notifications/message", "params": map[string]any{"level": "info", "data": "ready"}})

	for scanner.Scan() {
		msg := rpcMessage{}
		if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
			continue
		}

		if resp := mcpHandle(msg); resp != nil {
			enc.Encode(resp)
		}
	}
}

// MCPHTTP serves MCP over the streamable HTTP transport; when sse is true responses are sent as event streams
func MCPHTTP(sse bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusOK)
			return
		}

		msg := rpcMessage{}
		if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}

		if msg.Method == "initialize" {
			w.Header().Set("Mcp-Session-Id", "fixture-session")
		} else if r.Header.Get("Mcp-Session-Id") != "fixture-session" {
			http.Error(w, "missing session", http.StatusBadRequest)
			return
		}

		resp := mcpHandle(msg)
		if resp == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}

		respBytes, _ := json.Marshal(resp)
		if sse {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n")
			fmt.Fprintf(w, "event: message\ndata: %s\n\n", respBytes)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		w.Write(respBytes)
	})
}

// A2A serves an agent card and a JSON-RPC message/send endpoint at /a2a.
// When legacyCard is true the card is served only at the older /.well-known/agent.json path.
func A2A(legacyCard bool) http.Handler {
	mux := http.NewServeMux()

	cardPath := "/.well-known/agent-card.json"
	if legacyCard {
		cardPath = "/.well-known/agent.json"
	}

	mux.HandleFunc(cardPath, func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"name":               "fixture-agent",
			"description":        "summarizes text",
			"url":                "http://" + r.Host + "/a2a",
			"version":            "0.0.0",
			"protocolVersion":    "0.3.0",
			"defaultInputModes":  []string{"text/plain"},
			"defaultOutputModes": []string{"text/plain"},
			"capabilities":       map[string]any{"streaming": false},
			"skills":             []map[string]any{{"id": "summarize", "name": "Summarize", "tags": []string{"text"}}},
		})
	})

	mux.HandleFunc("/a2a", func(w http.ResponseWriter, r *http.Request) {
		req := struct {
			ID     int    `json:"id"`
			Method string `json:"method"`
			Params struct {
				Message struct {
					Parts []struct {
						Text string `json:"text"`
					} `json:"parts"`
				} `json:"message"`
			} `json:"params"`
		}{}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Method != "message/send" || len(req.Params.Message.Parts) == 0 {
			json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": map[string]any{"code": -32600, "message": "invalid request"}})
			return
		}

		json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": map[string]any{
			"kind":      "task",
			"id":        "task-1",
			"status":    map[string]any{"state": "completed"},
			"artifacts": []map[string]any{{"parts": []map[string]any{{"kind": "text", "text": "done: " + req.Params.Message.Parts[0].Text}}}},
		}})
	})

	return mux
}
