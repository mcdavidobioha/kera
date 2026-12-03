---
'kera-mcp': minor
'kera-terminal': minor
---

Flag a request for your agent: the dashboard's Ask-your-agent panel gains a "Flag this request for my agent" checkbox. MCP `list_requests` now lists flagged captures first and every list item and `inspect_request` result carries a `flagged` field. The flag is stored with the capture and removed when the capture is deleted. This release upgrades the shared traffic database (schema version 2), so older Kera versions can no longer open it: update `kera-mcp` and `kera-terminal` together. Code that builds `KeraService` with its own repository object now needs a `setFlagged(id, flagged)` method.
