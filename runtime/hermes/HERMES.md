# Hermes — runtime contract (discovery-first)

Hermes is never assumed present and its paths are never guessed. `pla-hermes
discover` runs a fixed probe list and records the *evidence* for each probe.

## Probes

| class | probe |
|-------|-------|
| env | `HERMES_HOME`, `HERMES_BIN`, `HERMES_MCP_URL`, `HERMES_CONFIG` |
| bin | `hermes`, `hermes-cli`, `hermesc` on `PATH` |
| paths | `~/.hermes`, `~/hermes`, `/opt/hermes`, `/usr/local/lib/hermes`, `$PREFIX/opt/hermes` (Termux) |
| cli capability | `<bin> --help` / `--version`, parsed into a subcommand list |
| mcp capability | `mcpServers` entries named `hermes*` in `~/.claude.json`, `~/.config/claude/*.json`, `~/.config/mcp/*.json`, `./.mcp.json`, `$HERMES_CONFIG` |

## Report

`runtime/hermes/` holds only the contract. Discovery output is written to the
workspace at `evidence/hermes-discovery.json`:

```json
{
  "schema": "platformula.discovery/v1",
  "subject": "hermes",
  "status": "PRESENT | BLOCKED_HERMES_NOT_FOUND",
  "probes": [ { "class": "bin", "probe": "hermes", "found": false, "evidence": "not on PATH" } ],
  "cli": { "found": false, "bin": null, "version": null, "subcommands": [] },
  "mcp": { "found": false, "servers": [], "config_files_scanned": [] }
}
```

A probe that was not run is recorded as `"skipped"` with a reason. Absence is
reported as absence — there is no fallback that manufactures a capability.
