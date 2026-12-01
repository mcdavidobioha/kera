---
'kera-mcp': minor
'kera-terminal': minor
---

Set up cloudflared automatically when `--tunnel` is enabled. Kera uses an explicit
`KERA_CLOUDFLARED_PATH` or a system executable first, then downloads and caches the
native executable when needed. Installer output stays off MCP stdout.
