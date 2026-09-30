package runner

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cohix/modelplexer/internal/fixtures"
	"github.com/cohix/modelplexer/pkg/config"
)

func TestWorkflowWithLLMuxToolAndAgent(t *testing.T) {
	llmux := httptest.NewServer(fixtures.LLMux())
	defer llmux.Close()

	mcp := httptest.NewServer(fixtures.MCPHTTP(false))
	defer mcp.Close()

	a2a := httptest.NewServer(fixtures.A2A(false))
	defer a2a.Close()

	cfg := &config.Config{
		Workflows: []config.Workflow{{
			Name: "wf",
			Stages: []config.Stage{{
				Name: "s",
				Steps: []config.Step{
					{Type: "tool", Ref: "tools", Action: "list", Var: "tools"},
					{Type: "agent", Ref: "helper", Action: "discover", Var: "card"},
					{Type: "service", Ref: "phone", Action: "completion", Params: map[string]string{"prompt": "tools=$tools q=$_input"}, Var: "_response"},
				},
			}},
		}},
		Services: []config.Service{{Name: "phone", Type: "llmux", Config: map[string]string{"url": llmux.URL, "model": "m"}}},
		Tools:    []config.Tool{{Name: "tools", Type: "mcp", Config: map[string]string{"url": mcp.URL}}},
		Agents:   []config.Agent{{Name: "helper", Type: "a2a", Config: map[string]string{"url": a2a.URL}}},
	}

	r, _ := New(cfg)

	res, err := r.RunWorkflow("wf", map[string]string{"_input": "hi"})
	if err != nil {
		t.Fatalf("RunWorkflow: %v", err)
	}

	completion := res.Vars["_response"].Service.Completion
	if !strings.HasPrefix(completion, "echo[m]: tools=[{\"name\":\"echo\"") || !strings.HasSuffix(completion, "q=hi") {
		t.Fatalf("unexpected completion %q", completion)
	}

	if !strings.Contains(res.Vars["card"].String, "fixture-agent") {
		t.Fatalf("unexpected card var %q", res.Vars["card"].String)
	}
}

func TestToolAndAgentSideEffectActionsRejected(t *testing.T) {
	cfg := &config.Config{
		Workflows: []config.Workflow{
			{Name: "call", Stages: []config.Stage{{Steps: []config.Step{{Type: "tool", Ref: "t", Action: "call"}}}}},
			{Name: "send", Stages: []config.Stage{{Steps: []config.Step{{Type: "agent", Ref: "a", Action: "send"}}}}},
		},
		Tools:  []config.Tool{{Name: "t", Type: "mcp", Config: map[string]string{"url": "http://127.0.0.1:1"}}},
		Agents: []config.Agent{{Name: "a", Type: "a2a", Config: map[string]string{"url": "http://127.0.0.1:1"}}},
	}

	r, _ := New(cfg)

	for _, wf := range []string{"call", "send"} {
		if _, err := r.RunWorkflow(wf, map[string]string{"_input": "x"}); err == nil || !strings.Contains(err.Error(), "invalid action") {
			t.Fatalf("workflow %s: expected invalid action error, got %v", wf, err)
		}
	}
}

func TestExtensionStep(t *testing.T) {
	RegisterStep("test-upper", func(cfg *config.Config, stp config.Step, vars map[string]Multivar) (*Multivar, string, error) {
		in, err := ResolveParam("in", stp.Params, vars, false)
		if err != nil {
			return nil, "", err
		}

		return &Multivar{String: strings.ToUpper(in.String)}, stp.Var, nil
	})

	cfg := &config.Config{Workflows: []config.Workflow{{
		Name:   "wf",
		Stages: []config.Stage{{Steps: []config.Step{{Type: "test-upper", Params: map[string]string{"in": "$_input"}, Var: "_response"}}}},
	}, {
		Name:   "bad",
		Stages: []config.Stage{{Steps: []config.Step{{Type: "no-such-step"}}}},
	}}}

	r, _ := New(cfg)

	res, err := r.RunWorkflow("wf", map[string]string{"_input": "abc"})
	if err != nil || res.Vars["_response"].String != "ABC" {
		t.Fatalf("unexpected result %+v, %v", res, err)
	}

	if _, err := r.RunWorkflow("bad", map[string]string{"_input": "abc"}); err == nil || !strings.Contains(err.Error(), "invalid type") {
		t.Fatalf("expected invalid type error, got %v", err)
	}
}
