// Package platformula adds Platformula capability metadata and Logic Lattice execution
// proposals on top of Modelplexer. It only reads Modelplexer config and plugins; removing
// this package and cmd/pfmplexsrv leaves upstream Modelplexer behaviour unchanged.
//
// Invariant: models propose -> Modelplexer orchestrates -> Logic Lattice authorizes ->
// executor commits -> evidence verifies. Nothing in this package authorizes execution.
package platformula

import (
	"fmt"
	"os"
	"path/filepath"
	"time"

	"gopkg.in/yaml.v2"
)

// Authority is the only authority whose authorizations Commit accepts
const Authority = "logic-lattice"

// Section is the `platformula:` section of a Modelplexer config file
type Section struct {
	Node         NodeConfig `json:"node" yaml:"node"`
	ProbeTimeout string     `json:"probeTimeout" yaml:"probeTimeout"`
}

// NodeConfig describes the node this Modelplexer instance runs on
type NodeConfig struct {
	ID       string       `json:"id" yaml:"id"`
	Role     string       `json:"role" yaml:"role"`
	Locality string       `json:"locality" yaml:"locality"`
	Device   DeviceConfig `json:"device" yaml:"device"`
}

// DeviceConfig lists operator-declared device capabilities
type DeviceConfig struct {
	Capabilities []string `json:"capabilities" yaml:"capabilities"`
}

// ReadSectionFromFile reads the platformula section from a Modelplexer config file
func ReadSectionFromFile(configFilePath string) (*Section, error) {
	fileBytes, err := os.ReadFile(filepath.Clean(configFilePath))
	if err != nil {
		return nil, fmt.Errorf("failed to ReadFile: %w", err)
	}

	file := struct {
		Platformula Section `yaml:"platformula"`
	}{}
	if err := yaml.Unmarshal(fileBytes, &file); err != nil {
		return nil, fmt.Errorf("failed to yaml.Unmarshal: %w", err)
	}

	if _, err := file.Platformula.probeTimeout(); err != nil {
		return nil, err
	}

	return &file.Platformula, nil
}

func (s *Section) probeTimeout() (time.Duration, error) {
	if s.ProbeTimeout == "" {
		return 3 * time.Second, nil
	}

	d, err := time.ParseDuration(s.ProbeTimeout)
	if err != nil {
		return 0, fmt.Errorf("platformula has invalid probeTimeout %q: %w", s.ProbeTimeout, err)
	}

	return d, nil
}
