package runner

import (
	"encoding/json"
	"fmt"

	"github.com/cohix/modelplexer/pkg/config"
	"github.com/cohix/modelplexer/pkg/tool"
)

// runTool runs read-only tool actions. Tool calls are side-effecting and are deliberately not
// exposed as a workflow action; they are performed by an executor after authorization.
func (r *Runner) runTool(stp config.Step, vars map[string]Multivar) (*Multivar, string, error) {
	var mult *Multivar

	tl := r.tool(stp.Ref)
	if tl == nil {
		return nil, "", fmt.Errorf("tool with ref %s not found", stp.Ref)
	}

	switch stp.Action {
	case "list":
		tools, err := tl.List()
		if err != nil {
			return nil, "", fmt.Errorf("tool with ref %s resulted in error: %w", stp.Ref, err)
		}

		listBytes, err := json.Marshal(tools)
		if err != nil {
			return nil, "", fmt.Errorf("failed to json.Marshal: %w", err)
		}

		mult = &Multivar{Tool: &tool.Result{Tools: tools}, String: string(listBytes)}
	default:
		return nil, "", fmt.Errorf("tool with ref %s called with invalid action %s", stp.Ref, stp.Action)
	}

	key := "tool"
	if stp.Var != "" {
		key = stp.Var
	}

	return mult, key, nil
}

func (r *Runner) tool(ref string) tool.Tool {
	for _, tl := range r.config.Tools {
		if tl.Name == ref {
			return tool.ToolOfType(tl.Type, tl.Config)
		}
	}

	return nil
}
