---
'kera-terminal': minor
'kera-mcp': major
---

Add `kera mcp` so the umbrella `kera-terminal` package owns the `kera` command across MCP,
proxy, terminal, and dashboard modes. `kera-mcp` keeps its dedicated lightweight MCP entrypoint
and library export, but its executable is now `kera-mcp` instead of the conflicting `kera` name.
