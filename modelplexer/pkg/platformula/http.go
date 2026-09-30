package platformula

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/cohix/modelplexer/pkg/config"
)

// Handler serves read-only capability metadata and proposal creation.
// There is intentionally no endpoint that executes or authorizes anything.
type Handler struct {
	config  *config.Config
	section *Section
}

// NewHandler returns a Handler for the given config
func NewHandler(cfg *config.Config, sec *Section) *Handler {
	return &Handler{config: cfg, section: sec}
}

// Capabilities serves GET /platformula/capabilities
func (h *Handler) Capabilities(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	writeJSON(w, http.StatusOK, Capabilities(h.config, h.section))
}

// Proposals serves POST /platformula/proposals
func (h *Handler) Proposals(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	p, err := Propose(h.config, h.section, body)
	if err != nil {
		status := http.StatusServiceUnavailable
		if errors.Is(err, ErrInvalidRequest) {
			status = http.StatusUnprocessableEntity
		}

		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}

	slog.Info("execution proposal created", "id", p.ID, "kind", p.Action.Kind, "ref", p.Action.Ref, "target", p.Action.Target)

	writeJSON(w, http.StatusCreated, p)
}

// Mount registers the handlers on anything with a Handle method (such as server.Server)
func (h *Handler) Mount(mux interface{ Handle(string, http.Handler) }) {
	mux.Handle("/platformula/capabilities", http.HandlerFunc(h.Capabilities))
	mux.Handle("/platformula/proposals", http.HandlerFunc(h.Proposals))
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Error("failed to encode response", "error", err)
	}
}
