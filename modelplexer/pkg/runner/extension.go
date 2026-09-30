package runner

import (
	"sync"

	"github.com/cohix/modelplexer/pkg/config"
)

// StepFunc runs a workflow step of an externally registered type and returns
// the resulting var and the key it should be stored under
type StepFunc func(cfg *config.Config, stp config.Step, vars map[string]Multivar) (*Multivar, string, error)

var (
	extensions    = map[string]StepFunc{}
	extensionLock = sync.RWMutex{}
)

// RegisterStep registers a handler for workflow steps of the given type.
// Built-in step types always take precedence.
func RegisterStep(stepType string, fn StepFunc) {
	extensionLock.Lock()
	defer extensionLock.Unlock()

	extensions[stepType] = fn
}

func extensionStep(stepType string) StepFunc {
	extensionLock.RLock()
	defer extensionLock.RUnlock()

	return extensions[stepType]
}

// ResolveParam resolves a step param against the workflow vars (for use by registered steps)
func ResolveParam(key string, params map[string]string, vars map[string]Multivar, optional bool) (*Multivar, error) {
	return resolveParam(key, params, vars, optional)
}
