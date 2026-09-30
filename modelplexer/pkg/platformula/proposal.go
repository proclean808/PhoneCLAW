package platformula

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/cohix/modelplexer/pkg/agent"
	"github.com/cohix/modelplexer/pkg/config"
	"github.com/cohix/modelplexer/pkg/tool"
)

// ProposalSchema identifies the execution proposal format submitted to Logic Lattice
const ProposalSchema = "platformula.execution-proposal/v1"

// Request is an actionable request, typically produced by a model
type Request struct {
	Kind      string         `json:"kind"`   // tool | agent
	Ref       string         `json:"ref"`    // tool or agent plugin name
	Target    string         `json:"target"` // tool name (tool) or skill id (agent, optional)
	Arguments map[string]any `json:"arguments,omitempty"`
	Message   string         `json:"message,omitempty"` // task text (agent)
	Rationale string         `json:"rationale,omitempty"`
	Proposer  string         `json:"proposer,omitempty"`
}

// Action is the exact operation an executor would perform; ActionDigest binds to it
type Action struct {
	Kind      string         `json:"kind"`
	Provider  string         `json:"provider"`
	Ref       string         `json:"ref"`
	Target    string         `json:"target"`
	Arguments map[string]any `json:"arguments,omitempty"`
	Message   string         `json:"message,omitempty"`
}

// Proposal is an execution proposal. It carries no authority: Logic Lattice decides.
type Proposal struct {
	Schema           string                   `json:"schema"`
	ID               string                   `json:"id"`
	CreatedAt        time.Time                `json:"createdAt"`
	Node             string                   `json:"node"`
	Proposer         string                   `json:"proposer,omitempty"`
	Rationale        string                   `json:"rationale,omitempty"`
	Action           Action                   `json:"action"`
	ActionDigest     string                   `json:"actionDigest"`
	Capability       *Capability              `json:"capability,omitempty"`
	Authorization    AuthorizationRequirement `json:"authorization"`
	EvidenceRequired []string                 `json:"evidenceRequired"`
	Warnings         []string                 `json:"warnings,omitempty"`
}

// AuthorizationRequirement states that the proposal must be authorized before execution
type AuthorizationRequirement struct {
	Required  bool   `json:"required"`
	Authority string `json:"authority"`
	Status    string `json:"status"`
}

// ErrInvalidRequest is returned (wrapped) when a request cannot become a proposal
var ErrInvalidRequest = errors.New("invalid request")

// authorityKeys are request keys a model might use to claim authorization; they are ignored
var authorityKeys = []string{"authorized", "authorization", "approved", "approval", "execute", "commit", "status"}

var evidenceRequired = []string{"proposalId", "actionDigest", "authorizationRef", "startedAt", "finishedAt", "outcome", "resultDigest"}

// Propose validates a raw actionable request against the configured capabilities and returns
// an execution proposal. Any authorization claims in the request are discarded.
func Propose(cfg *config.Config, sec *Section, raw []byte) (*Proposal, error) {
	fields := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, fmt.Errorf("%w: request is not a JSON object: %v", ErrInvalidRequest, err)
	}

	req := Request{}
	if err := json.Unmarshal(raw, &req); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
	}

	node := DetectNode(sec.Node)
	timeout, _ := sec.probeTimeout()

	p := &Proposal{
		Schema:           ProposalSchema,
		CreatedAt:        time.Now().UTC(),
		Node:             node.ID,
		Proposer:         req.Proposer,
		Rationale:        req.Rationale,
		Authorization:    AuthorizationRequirement{Required: true, Authority: Authority, Status: "pending"},
		EvidenceRequired: evidenceRequired,
	}

	for _, k := range authorityKeys {
		if _, exists := fields[k]; exists {
			p.Warnings = append(p.Warnings, fmt.Sprintf("ignored request field %q: proposals cannot carry authorization", k))
		}
	}

	switch req.Kind {
	case "tool":
		if err := proposeTool(cfg, req, node.ID, timeout, p); err != nil {
			return nil, err
		}
	case "agent":
		if err := proposeAgent(cfg, req, node.ID, timeout, p); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("%w: kind must be tool or agent, got %q", ErrInvalidRequest, req.Kind)
	}

	digest, err := ActionDigest(p.Action)
	if err != nil {
		return nil, err
	}

	p.ActionDigest = digest

	id, err := newID()
	if err != nil {
		return nil, err
	}

	p.ID = id

	return p, nil
}

func proposeTool(cfg *config.Config, req Request, nodeID string, timeout time.Duration, p *Proposal) error {
	var tc *config.Tool
	for i := range cfg.Tools {
		if cfg.Tools[i].Name == req.Ref {
			tc = &cfg.Tools[i]
		}
	}

	if tc == nil {
		return fmt.Errorf("%w: tool with ref %q not configured", ErrInvalidRequest, req.Ref)
	}

	if req.Target == "" {
		return fmt.Errorf("%w: tool request missing target", ErrInvalidRequest)
	}

	var capability *Capability
	for _, c := range probeTool(*tc, nodeID, timeout) {
		if c.Error != "" {
			return fmt.Errorf("tool with ref %q unavailable: %s", req.Ref, c.Error)
		}

		if c.Target == req.Target {
			capability = &c
		}
	}

	if capability == nil {
		return fmt.Errorf("%w: tool %q not offered by %q", ErrInvalidRequest, req.Target, req.Ref)
	}

	if d, ok := capability.Detail.(tool.Descriptor); ok {
		if missing := missingRequired(d.InputSchema, req.Arguments); len(missing) > 0 {
			return fmt.Errorf("%w: tool %q missing required arguments %v", ErrInvalidRequest, req.Target, missing)
		}
	}

	args := req.Arguments
	if args == nil {
		args = map[string]any{}
	}

	p.Capability = capability
	p.Action = Action{Kind: "tool", Provider: tc.Type, Ref: tc.Name, Target: req.Target, Arguments: args}

	return nil
}

func proposeAgent(cfg *config.Config, req Request, nodeID string, timeout time.Duration, p *Proposal) error {
	var ac *config.Agent
	for i := range cfg.Agents {
		if cfg.Agents[i].Name == req.Ref {
			ac = &cfg.Agents[i]
		}
	}

	if ac == nil {
		return fmt.Errorf("%w: agent with ref %q not configured", ErrInvalidRequest, req.Ref)
	}

	if strings.TrimSpace(req.Message) == "" {
		return fmt.Errorf("%w: agent request missing message", ErrInvalidRequest)
	}

	c := probeAgent(*ac, nodeID, timeout)
	if c.Error != "" {
		return fmt.Errorf("agent with ref %q unavailable: %s", req.Ref, c.Error)
	}

	if req.Target != "" {
		found := false
		if card, ok := c.Detail.(*agent.Card); ok {
			for _, s := range card.Skills {
				found = found || s.ID == req.Target
			}
		}

		if !found {
			return fmt.Errorf("%w: agent %q does not offer skill %q", ErrInvalidRequest, req.Ref, req.Target)
		}
	}

	p.Capability = &c
	p.Action = Action{Kind: "agent", Provider: ac.Type, Ref: ac.Name, Target: req.Target, Message: req.Message}

	return nil
}

// ActionDigest returns the sha256 digest of the action's JSON encoding (encoding/json sorts map keys)
func ActionDigest(a Action) (string, error) {
	return digestOf(a)
}

func digestOf(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", fmt.Errorf("failed to json.Marshal: %w", err)
	}

	sum := sha256.Sum256(b)

	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

func missingRequired(schema json.RawMessage, args map[string]any) []string {
	s := struct {
		Required []string `json:"required"`
	}{}
	if len(schema) == 0 || json.Unmarshal(schema, &s) != nil {
		return nil
	}

	missing := []string{}
	for _, r := range s.Required {
		if _, exists := args[r]; !exists {
			missing = append(missing, r)
		}
	}

	sort.Strings(missing)

	return missing
}

// ExtractJSONObject returns the first decodable JSON object embedded in model output
func ExtractJSONObject(text string) ([]byte, error) {
	for i := strings.IndexByte(text, '{'); i >= 0; {
		dec := json.NewDecoder(strings.NewReader(text[i:]))

		obj := json.RawMessage{}
		if err := dec.Decode(&obj); err == nil && bytes.HasPrefix(obj, []byte("{")) {
			return obj, nil
		}

		next := strings.IndexByte(text[i+1:], '{')
		if next < 0 {
			break
		}

		i += next + 1
	}

	return nil, fmt.Errorf("%w: no JSON object found in model output", ErrInvalidRequest)
}

func newID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("failed to rand.Read: %w", err)
	}

	return "prop_" + hex.EncodeToString(b), nil
}
