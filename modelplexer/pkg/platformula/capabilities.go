package platformula

import (
	"net"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/cohix/modelplexer/pkg/agent"
	"github.com/cohix/modelplexer/pkg/config"
	"github.com/cohix/modelplexer/pkg/service"
	"github.com/cohix/modelplexer/pkg/tool"
)

// Capability describes one model, tool, or agent reachable through Modelplexer
type Capability struct {
	Kind          string    `json:"kind"`     // model | tool | agent
	Ref           string    `json:"ref"`      // plugin name in the Modelplexer config
	Provider      string    `json:"provider"` // plugin type: llmux | ollama | mcp | a2a
	Target        string    `json:"target"`   // model name | tool name | agent name
	Node          string    `json:"node"`
	Locality      string    `json:"locality"` // local | cloud
	Available     bool      `json:"available"`
	Probe         string    `json:"probe"` // how availability was measured
	LatencyMS     int64     `json:"latencyMs"`
	ContextWindow int       `json:"contextWindow,omitempty"`
	Detail        any       `json:"detail,omitempty"`
	Error         string    `json:"error,omitempty"`
	CheckedAt     time.Time `json:"checkedAt"`
}

// Snapshot is the full capability view of a Modelplexer node
type Snapshot struct {
	Node         NodeInfo     `json:"node"`
	Capabilities []Capability `json:"capabilities"`
	GeneratedAt  time.Time    `json:"generatedAt"`
}

// Capabilities probes every configured service, tool, and agent concurrently
func Capabilities(cfg *config.Config, sec *Section) *Snapshot {
	node := DetectNode(sec.Node)
	timeout, _ := sec.probeTimeout()

	groups := make([][]Capability, len(cfg.Services)+len(cfg.Tools)+len(cfg.Agents))
	wg := sync.WaitGroup{}

	i := 0
	for _, s := range cfg.Services {
		wg.Add(1)
		go func(slot int, s config.Service) {
			defer wg.Done()
			groups[slot] = []Capability{probeService(s, node.ID, timeout)}
		}(i, s)
		i++
	}

	for _, t := range cfg.Tools {
		wg.Add(1)
		go func(slot int, t config.Tool) {
			defer wg.Done()
			groups[slot] = probeTool(t, node.ID, timeout)
		}(i, t)
		i++
	}

	for _, a := range cfg.Agents {
		wg.Add(1)
		go func(slot int, a config.Agent) {
			defer wg.Done()
			groups[slot] = []Capability{probeAgent(a, node.ID, timeout)}
		}(i, a)
		i++
	}

	wg.Wait()

	snap := &Snapshot{Node: node, Capabilities: []Capability{}, GeneratedAt: time.Now().UTC()}
	for _, g := range groups {
		snap.Capabilities = append(snap.Capabilities, g...)
	}

	return snap
}

// probeService checks that the model endpoint accepts connections. It deliberately does not
// send a completion: for llmux that would wake (and switch to) the model as a side effect.
func probeService(s config.Service, nodeID string, timeout time.Duration) Capability {
	c := Capability{
		Kind:      "model",
		Ref:       s.Name,
		Provider:  s.Type,
		Target:    s.Config["model"],
		Node:      nodeOf(s.Config, nodeID),
		Probe:     "tcp-connect",
		CheckedAt: time.Now().UTC(),
	}

	if cw, err := strconv.Atoi(s.Config["contextWindow"]); err == nil {
		c.ContextWindow = cw
	}

	endpoint := ""
	switch s.Type {
	case "llmux":
		endpoint = service.LLMuxURL(s.Config)
	case "ollama":
		endpoint = "http://localhost:11434" // fixed in the upstream ollama service
	default:
		c.Probe = "none"
		c.Error = "no probe for service type " + s.Type
		c.Locality = localityOf(s.Config, "")
		return c
	}

	c.Locality = localityOf(s.Config, endpoint)

	u, err := url.Parse(endpoint)
	if err != nil {
		c.Error = err.Error()
		return c
	}

	host := u.Host
	if u.Port() == "" {
		port := "80"
		if u.Scheme == "https" {
			port = "443"
		}
		host = net.JoinHostPort(u.Hostname(), port)
	}

	start := time.Now()
	conn, err := net.DialTimeout("tcp", host, timeout)
	c.LatencyMS = time.Since(start).Milliseconds()

	if err != nil {
		c.Error = err.Error()
		return c
	}

	conn.Close()
	c.Available = true

	return c
}

func probeTool(t config.Tool, nodeID string, timeout time.Duration) []Capability {
	base := Capability{
		Kind:      "tool",
		Ref:       t.Name,
		Provider:  t.Type,
		Node:      nodeOf(t.Config, nodeID),
		Locality:  localityOf(t.Config, t.Config["url"]),
		Probe:     "discovery",
		CheckedAt: time.Now().UTC(),
	}

	tl := tool.ToolOfType(t.Type, withTimeout(t.Config, timeout))
	if tl == nil {
		base.Error = "unknown tool type " + t.Type
		return []Capability{base}
	}

	start := time.Now()
	tools, err := tl.List()
	base.LatencyMS = time.Since(start).Milliseconds()

	if err != nil {
		base.Error = err.Error()
		return []Capability{base}
	}

	caps := make([]Capability, 0, len(tools))
	for _, d := range tools {
		c := base
		c.Target = d.Name
		c.Available = true
		c.Detail = d
		caps = append(caps, c)
	}

	return caps
}

func probeAgent(a config.Agent, nodeID string, timeout time.Duration) Capability {
	c := Capability{
		Kind:      "agent",
		Ref:       a.Name,
		Provider:  a.Type,
		Node:      nodeOf(a.Config, nodeID),
		Locality:  localityOf(a.Config, a.Config["url"]),
		Probe:     "discovery",
		CheckedAt: time.Now().UTC(),
	}

	ag := agent.AgentOfType(a.Type, withTimeout(a.Config, timeout))
	if ag == nil {
		c.Error = "unknown agent type " + a.Type
		return c
	}

	start := time.Now()
	card, err := ag.Card()
	c.LatencyMS = time.Since(start).Milliseconds()

	if err != nil {
		c.Error = err.Error()
		return c
	}

	c.Target = card.Name
	c.Available = true
	c.Detail = card

	return c
}

// localityOf returns the configured locality, or derives it from the endpoint host:
// loopback, private, link-local, and non-URL (stdio) endpoints are local
func localityOf(cfg map[string]string, endpoint string) string {
	if l := cfg["locality"]; l != "" {
		return l
	}

	if endpoint == "" {
		return "local"
	}

	u, err := url.Parse(endpoint)
	if err != nil {
		return "cloud"
	}

	host := u.Hostname()
	if host == "localhost" {
		return "local"
	}

	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()) {
		return "local"
	}

	return "cloud"
}

func nodeOf(cfg map[string]string, nodeID string) string {
	if n := cfg["node"]; n != "" {
		return n
	}

	return nodeID
}

func withTimeout(cfg map[string]string, timeout time.Duration) map[string]string {
	out := make(map[string]string, len(cfg)+1)
	for k, v := range cfg {
		out[k] = v
	}

	if _, exists := out["timeout"]; !exists {
		out["timeout"] = timeout.String()
	}

	return out
}
