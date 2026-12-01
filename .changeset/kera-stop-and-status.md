---
'kera-terminal': minor
'kera-mcp': minor
---

Track active Kera instances and stop them gracefully with `kera status`, `kera stop`, and
the MCP tools `get_status` and `stop_server`. Shutdown requests authenticate to the registered
instance, protecting unrelated processes from stale or recycled PIDs.
