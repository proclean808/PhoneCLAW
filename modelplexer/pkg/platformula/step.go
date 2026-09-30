package platformula

import (
	"encoding/json"
	"fmt"

	"github.com/cohix/modelplexer/pkg/config"
	"github.com/cohix/modelplexer/pkg/runner"
)

// RegisterSteps registers the `proposal` workflow step type, which turns model output
// containing a JSON action request into an execution proposal:
//
//	steps:
//	  - type: proposal
//	    action: create
//	    params:
//	      request: $_response   # model output containing a JSON action request
//	      proposer: llmux/phone # optional
//	    var: _response
func RegisterSteps(sec *Section) {
	runner.RegisterStep("proposal", func(cfg *config.Config, stp config.Step, vars map[string]runner.Multivar) (*runner.Multivar, string, error) {
		if stp.Action != "create" {
			return nil, "", fmt.Errorf("proposal step called with invalid action %s", stp.Action)
		}

		req, err := runner.ResolveParam("request", stp.Params, vars, false)
		if err != nil {
			return nil, "", fmt.Errorf("failed to resolveParam 'request' for proposal: %w", err)
		}

		text := req.String
		if req.Service != nil {
			text = req.Service.Completion
		}

		raw, err := ExtractJSONObject(text)
		if err != nil {
			return nil, "", err
		}

		if proposer, exists := stp.Params["proposer"]; exists {
			fields := map[string]any{}
			if err := json.Unmarshal(raw, &fields); err != nil {
				return nil, "", fmt.Errorf("failed to json.Unmarshal: %w", err)
			}

			fields["proposer"] = proposer
			if raw, err = json.Marshal(fields); err != nil {
				return nil, "", fmt.Errorf("failed to json.Marshal: %w", err)
			}
		}

		p, err := Propose(cfg, sec, raw)
		if err != nil {
			return nil, "", fmt.Errorf("failed to Propose: %w", err)
		}

		pBytes, err := json.Marshal(p)
		if err != nil {
			return nil, "", fmt.Errorf("failed to json.Marshal: %w", err)
		}

		key := "proposal"
		if stp.Var != "" {
			key = stp.Var
		}

		return &runner.Multivar{Any: p, String: string(pBytes)}, key, nil
	})
}
