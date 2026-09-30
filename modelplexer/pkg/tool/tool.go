package tool

import "encoding/json"

// Tool represents a tool provider, such as an MCP server
type Tool interface {
	// List discovers the tools offered by the provider (read-only)
	List() ([]Descriptor, error)
	// Call invokes the named tool with the given arguments
	Call(name string, args map[string]any) (*Result, error)
}

// Descriptor describes a single tool offered by a provider
type Descriptor struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"inputSchema,omitempty"`
	Annotations json.RawMessage `json:"annotations,omitempty"`
}

// Result is the result of a tool call
type Result struct {
	Tools   []Descriptor    `json:"tools,omitempty"`
	Content json.RawMessage `json:"content,omitempty"`
	IsError bool            `json:"isError,omitempty"`
}

// ToolOfType returns a tool provider for the provided type
func ToolOfType(toolType string, config map[string]string) Tool {
	switch toolType {
	case "mcp":
		return &mcpTool{config}
	}

	return nil
}
