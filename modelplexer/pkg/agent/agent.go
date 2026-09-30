package agent

import "encoding/json"

// Agent represents a remote agent provider, such as an A2A agent
type Agent interface {
	// Card discovers the agent's identity and skills (read-only)
	Card() (*Card, error)
	// Send delegates a task to the agent as a text message
	Send(text string) (*Result, error)
}

// Card describes a remote agent and the skills it offers
type Card struct {
	Name               string          `json:"name"`
	Description        string          `json:"description,omitempty"`
	URL                string          `json:"url,omitempty"`
	Version            string          `json:"version,omitempty"`
	ProtocolVersion    string          `json:"protocolVersion,omitempty"`
	DefaultInputModes  []string        `json:"defaultInputModes,omitempty"`
	DefaultOutputModes []string        `json:"defaultOutputModes,omitempty"`
	Capabilities       json.RawMessage `json:"capabilities,omitempty"`
	Skills             []Skill         `json:"skills,omitempty"`
}

// Skill is a single capability advertised in an agent card
type Skill struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Tags        []string `json:"tags,omitempty"`
}

// Result is the result of delegating a task to an agent (an A2A Task or Message object)
type Result struct {
	Kind string          `json:"kind"`
	Raw  json.RawMessage `json:"raw"`
}

// AgentOfType returns an agent provider for the provided type
func AgentOfType(agentType string, config map[string]string) Agent {
	switch agentType {
	case "a2a":
		return &a2aAgent{config}
	}

	return nil
}
