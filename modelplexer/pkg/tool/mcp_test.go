package tool

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/cohix/modelplexer/internal/fixtures"
)

// TestMain lets the test binary act as a stdio MCP server when re-executed
func TestMain(m *testing.M) {
	if os.Getenv("MPLEX_FIXTURE_MCP") == "1" {
		fixtures.ServeMCPStdio(os.Stdin, os.Stdout)
		os.Exit(0)
	}

	os.Exit(m.Run())
}

func stdioConfig(t *testing.T) map[string]string {
	t.Setenv("MPLEX_FIXTURE_MCP", "1")
	return map[string]string{"command": os.Args[0], "args": "-test.run=^$", "timeout": "10s"}
}

func checkTools(t *testing.T, tl Tool) {
	t.Helper()

	tools, err := tl.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}

	if len(tools) != 1 || tools[0].Name != "echo" || !strings.Contains(string(tools[0].InputSchema), `"required"`) {
		t.Fatalf("unexpected tools %+v", tools)
	}

	res, err := tl.Call("echo", map[string]any{"text": "hello"})
	if err != nil {
		t.Fatalf("Call: %v", err)
	}

	content := []struct {
		Text string `json:"text"`
	}{}
	if err := json.Unmarshal(res.Content, &content); err != nil || len(content) != 1 || content[0].Text != "hello" {
		t.Fatalf("unexpected call result %s (%v)", res.Content, err)
	}

	if _, err := tl.Call("missing", nil); err == nil || !strings.Contains(err.Error(), "unknown tool") {
		t.Fatalf("expected unknown tool error, got %v", err)
	}
}

func TestMCPStdio(t *testing.T) {
	checkTools(t, ToolOfType("mcp", stdioConfig(t)))
}

func TestMCPHTTPJSON(t *testing.T) {
	srv := httptest.NewServer(fixtures.MCPHTTP(false))
	defer srv.Close()

	checkTools(t, ToolOfType("mcp", map[string]string{"url": srv.URL}))
}

func TestMCPHTTPEventStream(t *testing.T) {
	srv := httptest.NewServer(fixtures.MCPHTTP(true))
	defer srv.Close()

	checkTools(t, ToolOfType("mcp", map[string]string{"url": srv.URL}))
}

func TestMCPConfigErrors(t *testing.T) {
	if ToolOfType("nope", nil) != nil {
		t.Fatal("expected nil for unknown type")
	}

	if _, err := ToolOfType("mcp", map[string]string{}).List(); err == nil {
		t.Fatal("expected error for missing command/url")
	}

	if _, err := ToolOfType("mcp", map[string]string{"command": "/nonexistent/mcp"}).List(); err == nil {
		t.Fatal("expected error for missing executable")
	}
}
