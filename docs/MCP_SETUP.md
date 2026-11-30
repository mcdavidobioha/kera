# MCP Client Setup Guide

> **Status:** Planned for Milestone 5 (`@kera/mcp`).

Once Phase 1 is built, Kera will connect to any MCP-compatible coding assistant over `stdio` using `npx`:

```json
{
  "mcpServers": {
    "kera": {
      "command": "npx",
      "args": ["-y", "@kera/mcp", "--target", "http://127.0.0.1:3000", "--port", "4000"]
    }
  }
}
```

Client-specific configuration snippets for **Claude Code**, **Cursor**, **Windsurf**, and **Cline** will be documented here in Milestone 5.
