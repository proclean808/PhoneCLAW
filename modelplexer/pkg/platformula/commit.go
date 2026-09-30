package platformula

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/cohix/modelplexer/pkg/agent"
	"github.com/cohix/modelplexer/pkg/config"
	"github.com/cohix/modelplexer/pkg/tool"
)

// Authorization is a Logic Lattice decision for one proposal. Its Token is opaque to
// Modelplexer and is checked by the Verifier supplied by the executor.
type Authorization struct {
	ProposalID   string          `json:"proposalId"`
	ActionDigest string          `json:"actionDigest"`
	Authority    string          `json:"authority"`
	Reference    string          `json:"reference"`
	Token        json.RawMessage `json:"token,omitempty"`
}

// Verifier verifies an authorization against Logic Lattice (e.g. signature or callback check)
type Verifier func(p *Proposal, a *Authorization) error

// Evidence records what an executor committed for an authorized proposal
type Evidence struct {
	ProposalID       string          `json:"proposalId"`
	ActionDigest     string          `json:"actionDigest"`
	AuthorizationRef string          `json:"authorizationRef"`
	StartedAt        time.Time       `json:"startedAt"`
	FinishedAt       time.Time       `json:"finishedAt"`
	Outcome          string          `json:"outcome"` // committed | failed
	Result           json.RawMessage `json:"result,omitempty"`
	ResultDigest     string          `json:"resultDigest,omitempty"`
	Error            string          `json:"error,omitempty"`
}

// ErrUnauthorized is returned (wrapped) when a proposal may not be committed
var ErrUnauthorized = errors.New("unauthorized")

// Commit performs an authorized proposal's action. It is for executors only and is not
// exposed by the Modelplexer server. An error means nothing was executed; an execution
// failure is reported in the returned Evidence.
func Commit(cfg *config.Config, p *Proposal, a *Authorization, verify Verifier) (*Evidence, error) {
	if verify == nil {
		return nil, fmt.Errorf("%w: no verifier supplied", ErrUnauthorized)
	}

	if p == nil || a == nil {
		return nil, fmt.Errorf("%w: missing proposal or authorization", ErrUnauthorized)
	}

	digest, err := ActionDigest(p.Action)
	if err != nil {
		return nil, err
	}

	if digest != p.ActionDigest {
		return nil, fmt.Errorf("%w: proposal action does not match its digest", ErrUnauthorized)
	}

	if a.ProposalID != p.ID || a.ActionDigest != p.ActionDigest {
		return nil, fmt.Errorf("%w: authorization is not for this proposal", ErrUnauthorized)
	}

	if a.Authority != Authority {
		return nil, fmt.Errorf("%w: authority %q is not %q", ErrUnauthorized, a.Authority, Authority)
	}

	if err := verify(p, a); err != nil {
		return nil, fmt.Errorf("%w: verifier rejected authorization: %v", ErrUnauthorized, err)
	}

	ev := &Evidence{
		ProposalID:       p.ID,
		ActionDigest:     p.ActionDigest,
		AuthorizationRef: a.Reference,
		StartedAt:        time.Now().UTC(),
	}

	result, err := dispatch(cfg, p.Action)
	ev.FinishedAt = time.Now().UTC()

	if err != nil {
		ev.Outcome = "failed"
		ev.Error = err.Error()
		return ev, nil
	}

	resultBytes, err := json.Marshal(result)
	if err != nil {
		return nil, fmt.Errorf("failed to json.Marshal: %w", err)
	}

	ev.Outcome = "committed"
	ev.Result = resultBytes
	ev.ResultDigest, _ = digestOf(json.RawMessage(resultBytes))

	return ev, nil
}

func dispatch(cfg *config.Config, act Action) (any, error) {
	switch act.Kind {
	case "tool":
		for _, t := range cfg.Tools {
			if t.Name == act.Ref && t.Type == act.Provider {
				tl := tool.ToolOfType(t.Type, t.Config)
				if tl == nil {
					return nil, fmt.Errorf("unknown tool type %s", t.Type)
				}

				return tl.Call(act.Target, act.Arguments)
			}
		}
	case "agent":
		for _, ag := range cfg.Agents {
			if ag.Name == act.Ref && ag.Type == act.Provider {
				a := agent.AgentOfType(ag.Type, ag.Config)
				if a == nil {
					return nil, fmt.Errorf("unknown agent type %s", ag.Type)
				}

				return a.Send(act.Message)
			}
		}
	}

	return nil, fmt.Errorf("no %s provider %s/%s configured", act.Kind, act.Provider, act.Ref)
}

// VerifyEvidence checks that evidence belongs to the proposal and that its result is intact
func VerifyEvidence(p *Proposal, e *Evidence) error {
	if e.ProposalID != p.ID || e.ActionDigest != p.ActionDigest {
		return errors.New("evidence does not belong to proposal")
	}

	if e.AuthorizationRef == "" {
		return errors.New("evidence missing authorization reference")
	}

	if e.FinishedAt.Before(e.StartedAt) {
		return errors.New("evidence has invalid timestamps")
	}

	switch e.Outcome {
	case "committed":
		digest, err := digestOf(e.Result)
		if err != nil {
			return err
		}

		if digest != e.ResultDigest {
			return errors.New("evidence result does not match its digest")
		}
	case "failed":
		if e.Error == "" {
			return errors.New("failed evidence missing error")
		}
	default:
		return fmt.Errorf("evidence has unknown outcome %q", e.Outcome)
	}

	return nil
}
