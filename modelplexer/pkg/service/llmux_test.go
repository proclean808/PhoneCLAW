package service

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cohix/modelplexer/internal/fixtures"
)

func TestLLMuxCompletion(t *testing.T) {
	srv := httptest.NewServer(fixtures.LLMux())
	defer srv.Close()

	svc := ServiceOfType("llmux", map[string]string{"url": srv.URL + "/", "model": "qwen-0.5b"})
	if svc == nil {
		t.Fatal("ServiceOfType returned nil for llmux")
	}

	res, err := svc.Completion("hi")
	if err != nil {
		t.Fatalf("Completion: %v", err)
	}

	if res.Completion != "echo[qwen-0.5b]: hi" {
		t.Fatalf("unexpected completion %q", res.Completion)
	}
}

func TestLLMuxErrors(t *testing.T) {
	if _, err := ServiceOfType("llmux", map[string]string{}).Completion("hi"); err == nil || !strings.Contains(err.Error(), "model") {
		t.Fatalf("expected missing model error, got %v", err)
	}

	if _, err := ServiceOfType("llmux", map[string]string{"model": "m", "timeout": "soon"}).Completion("hi"); err == nil {
		t.Fatal("expected invalid timeout error")
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "model not found", http.StatusNotFound)
	}))
	defer srv.Close()

	_, err := ServiceOfType("llmux", map[string]string{"url": srv.URL, "model": "m"}).Completion("hi")
	if err == nil || !strings.Contains(err.Error(), "404") || !strings.Contains(err.Error(), "model not found") {
		t.Fatalf("expected 404 error with body, got %v", err)
	}

	empty := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"choices":[]}`))
	}))
	defer empty.Close()

	if _, err := ServiceOfType("llmux", map[string]string{"url": empty.URL, "model": "m"}).Completion("hi"); err == nil {
		t.Fatal("expected error for empty choices")
	}
}

func TestLLMuxDefaultURL(t *testing.T) {
	if got := LLMuxURL(map[string]string{}); got != "http://127.0.0.1:3000" {
		t.Fatalf("unexpected default url %s", got)
	}
}
