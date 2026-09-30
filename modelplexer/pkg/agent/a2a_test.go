package agent

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cohix/modelplexer/internal/fixtures"
)

func TestA2ACardAndSend(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		srv := httptest.NewServer(fixtures.A2A(legacy))

		ag := AgentOfType("a2a", map[string]string{"url": srv.URL + "/"})

		card, err := ag.Card()
		if err != nil {
			t.Fatalf("Card (legacy=%v): %v", legacy, err)
		}

		if card.Name != "fixture-agent" || len(card.Skills) != 1 || card.Skills[0].ID != "summarize" {
			t.Fatalf("unexpected card %+v", card)
		}

		res, err := ag.Send("the text")
		if err != nil {
			t.Fatalf("Send: %v", err)
		}

		task := struct {
			Status struct {
				State string `json:"state"`
			} `json:"status"`
		}{}
		if res.Kind != "task" || json.Unmarshal(res.Raw, &task) != nil || task.Status.State != "completed" {
			t.Fatalf("unexpected result %+v", res)
		}

		srv.Close()
	}
}

func TestA2AErrors(t *testing.T) {
	if _, err := AgentOfType("a2a", map[string]string{}).Card(); err == nil {
		t.Fatal("expected missing url error")
	}

	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()

	if _, err := AgentOfType("a2a", map[string]string{"url": srv.URL}).Card(); err == nil {
		t.Fatal("expected no card error")
	}

	if AgentOfType("nope", nil) != nil {
		t.Fatal("expected nil for unknown type")
	}
}
