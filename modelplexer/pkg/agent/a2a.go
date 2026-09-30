package agent

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// a2aAgent is a minimal Agent2Agent protocol client: agent card discovery and
// task delegation via the JSON-RPC message/send method.
//
// config keys:
//   - url (required): agent base URL; the card is fetched from /.well-known/agent-card.json
//     (falling back to the older /.well-known/agent.json)
//   - timeout: request timeout as a Go duration (default 60s)
type a2aAgent struct {
	config map[string]string
}

var cardPaths = []string{"/.well-known/agent-card.json", "/.well-known/agent.json"}

func (a *a2aAgent) Card() (*Card, error) {
	base, err := a.baseURL()
	if err != nil {
		return nil, err
	}

	client, err := a.client()
	if err != nil {
		return nil, err
	}

	for _, path := range cardPaths {
		resp, err := client.Get(base + path)
		if err != nil {
			return nil, fmt.Errorf("failed to Get agent card: %w", err)
		}

		if resp.StatusCode == http.StatusNotFound {
			resp.Body.Close()
			continue
		}

		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("received non-200 status code for agent card: %d", resp.StatusCode)
		}

		card := &Card{}
		err = json.NewDecoder(resp.Body).Decode(card)
		resp.Body.Close()

		if err != nil {
			return nil, fmt.Errorf("failed to decode agent card: %w", err)
		}

		return card, nil
	}

	return nil, fmt.Errorf("no agent card found at %s", base)
}

func (a *a2aAgent) Send(text string) (*Result, error) {
	card, err := a.Card()
	if err != nil {
		return nil, fmt.Errorf("failed to discover agent: %w", err)
	}

	endpoint := card.URL
	if endpoint == "" {
		endpoint, _ = a.baseURL()
	}

	client, err := a.client()
	if err != nil {
		return nil, err
	}

	msgID, err := randomID()
	if err != nil {
		return nil, err
	}

	reqBody := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "message/send",
		"params": map[string]any{
			"message": map[string]any{
				"kind":      "message",
				"role":      "user",
				"messageId": msgID,
				"parts":     []map[string]any{{"kind": "text", "text": text}},
			},
		},
	}

	reqBytes, err := json.Marshal(reqBody)
	if err != nil {
		return nil, fmt.Errorf("failed to json.Marshal: %w", err)
	}

	resp, err := client.Post(endpoint, "application/json", bytes.NewBuffer(reqBytes))
	if err != nil {
		return nil, fmt.Errorf("failed to Post: %w", err)
	}

	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("received non-200 status code: %d", resp.StatusCode)
	}

	rpcResp := struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}{}
	if err := json.NewDecoder(resp.Body).Decode(&rpcResp); err != nil {
		return nil, fmt.Errorf("failed to NewDecoder.Decode: %w", err)
	}

	if rpcResp.Error != nil {
		return nil, fmt.Errorf("message/send returned error %d: %s", rpcResp.Error.Code, rpcResp.Error.Message)
	}

	kind := struct {
		Kind string `json:"kind"`
	}{}
	if err := json.Unmarshal(rpcResp.Result, &kind); err != nil {
		return nil, fmt.Errorf("failed to json.Unmarshal message/send result: %w", err)
	}

	return &Result{Kind: kind.Kind, Raw: rpcResp.Result}, nil
}

func (a *a2aAgent) baseURL() (string, error) {
	u, exists := a.config["url"]
	if !exists || u == "" {
		return "", errors.New("a2a agent missing config key: url")
	}

	return strings.TrimSuffix(u, "/"), nil
}

func (a *a2aAgent) client() (*http.Client, error) {
	timeout := 60 * time.Second
	if t, exists := a.config["timeout"]; exists {
		d, err := time.ParseDuration(t)
		if err != nil {
			return nil, fmt.Errorf("a2a agent has invalid timeout %q: %w", t, err)
		}

		timeout = d
	}

	return &http.Client{Timeout: timeout}, nil
}

func randomID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("failed to rand.Read: %w", err)
	}

	return hex.EncodeToString(b), nil
}
