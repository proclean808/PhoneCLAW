package runner

import (
	"encoding/json"
	"fmt"

	"github.com/cohix/modelplexer/pkg/agent"
	"github.com/cohix/modelplexer/pkg/config"
)

// runAgent runs read-only agent actions. Task delegation is side-effecting and is deliberately not
// exposed as a workflow action; it is performed by an executor after authorization.
func (r *Runner) runAgent(stp config.Step, vars map[string]Multivar) (*Multivar, string, error) {
	var mult *Multivar

	ag := r.agent(stp.Ref)
	if ag == nil {
		return nil, "", fmt.Errorf("agent with ref %s not found", stp.Ref)
	}

	switch stp.Action {
	case "discover":
		card, err := ag.Card()
		if err != nil {
			return nil, "", fmt.Errorf("agent with ref %s resulted in error: %w", stp.Ref, err)
		}

		cardBytes, err := json.Marshal(card)
		if err != nil {
			return nil, "", fmt.Errorf("failed to json.Marshal: %w", err)
		}

		mult = &Multivar{Any: card, String: string(cardBytes)}
	default:
		return nil, "", fmt.Errorf("agent with ref %s called with invalid action %s", stp.Ref, stp.Action)
	}

	key := "agent"
	if stp.Var != "" {
		key = stp.Var
	}

	return mult, key, nil
}

func (r *Runner) agent(ref string) agent.Agent {
	for _, ag := range r.config.Agents {
		if ag.Name == ref {
			return agent.AgentOfType(ag.Type, ag.Config)
		}
	}

	return nil
}
