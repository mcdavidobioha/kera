---
'kera-terminal': minor
---

The dashboard's Session panel now lists the Kera processes running on this data directory (proxy, MCP servers and dashboards) with a confirmed Stop button each, shows the local proxy address, and shows how many requests are flagged for your agent. Stopping goes through the same authenticated control channel as `kera stop`. Code that builds `KeraService` with its own repository object now also needs a `countFlagged()` method.
