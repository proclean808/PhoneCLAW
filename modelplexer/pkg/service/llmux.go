package service

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

// llmuxService sends completions to an llmux proxy (https://github.com/doublewordai/llmux).
// llmux owns model routing and switching (it selects the backend from the request's model field),
// so this service only forwards the configured model name and never chooses between models itself.
//
// config keys:
//   - model (required): model name as defined in the llmux config
//   - url: llmux proxy base URL (default http://127.0.0.1:3000)
//   - timeout: request timeout as a Go duration (default 5m, allowing for llmux model wake time)
type llmuxService struct {
	config map[string]string
}

const llmuxDefaultURL = "http://127.0.0.1:3000"

type chatCompletionRequest struct {
	Model    string    `json:"model"`
	Stream   bool      `json:"stream"`
	Messages []message `json:"messages"`
}

type chatCompletionResponse struct {
	Choices []struct {
		Message message `json:"message"`
	} `json:"choices"`
}

// LLMuxURL returns the llmux base URL for the provided service config
func LLMuxURL(config map[string]string) string {
	if u, exists := config["url"]; exists && u != "" {
		return strings.TrimSuffix(u, "/")
	}

	return llmuxDefaultURL
}

func (l *llmuxService) Completion(prompt string) (*Result, error) {
	slog.Info("generating completion", "service", "llmux")

	model, exists := l.config["model"]
	if !exists {
		return nil, errors.New("llmux service missing config key: model")
	}

	timeout := 5 * time.Minute
	if t, exists := l.config["timeout"]; exists {
		d, err := time.ParseDuration(t)
		if err != nil {
			return nil, fmt.Errorf("llmux service has invalid timeout %q: %w", t, err)
		}

		timeout = d
	}

	reqBody := &chatCompletionRequest{
		Model:  model,
		Stream: false,
		Messages: []message{
			{
				Role:    "user",
				Content: prompt,
			},
		},
	}

	reqBytes, err := json.Marshal(reqBody)
	if err != nil {
		return nil, fmt.Errorf("failed to json.Marshal: %w", err)
	}

	req, err := http.NewRequest(http.MethodPost, LLMuxURL(l.config)+"/v1/chat/completions", bytes.NewBuffer(reqBytes))
	if err != nil {
		return nil, fmt.Errorf("failed to NewRequest: %w", err)
	}

	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: timeout}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to Do: %w", err)
	}

	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("received non-200 status code: %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	respBody := &chatCompletionResponse{}
	if err := json.NewDecoder(resp.Body).Decode(respBody); err != nil {
		return nil, fmt.Errorf("failed to NewDecoder.Decode: %w", err)
	}

	if len(respBody.Choices) == 0 {
		return nil, errors.New("llmux response contained no choices")
	}

	r := &Result{
		Completion: respBody.Choices[0].Message.Content,
	}

	return r, nil
}
