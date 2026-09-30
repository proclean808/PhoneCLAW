// pfstub runs a fixture for smoke tests:
//
//	pfstub llmux <addr>   OpenAI-compatible stand-in for llmux
//	pfstub a2a <addr>     A2A agent
//	pfstub mcp-http <addr> MCP server (streamable HTTP)
//	pfstub mcp            MCP server (stdio)
package main

import (
	"fmt"
	"net/http"
	"os"

	"github.com/cohix/modelplexer/internal/fixtures"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: pfstub llmux|a2a|mcp-http <addr> | pfstub mcp")
		os.Exit(1)
	}

	var h http.Handler
	switch os.Args[1] {
	case "mcp":
		fixtures.ServeMCPStdio(os.Stdin, os.Stdout)
		return
	case "llmux":
		h = fixtures.LLMux()
	case "a2a":
		h = fixtures.A2A(false)
	case "mcp-http":
		h = fixtures.MCPHTTP(false)
	default:
		fmt.Fprintln(os.Stderr, "unknown fixture:", os.Args[1])
		os.Exit(1)
	}

	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "missing <addr>")
		os.Exit(1)
	}

	if err := http.ListenAndServe(os.Args[2], h); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
