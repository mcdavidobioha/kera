---
'kera-terminal': minor
---

`kera listen` now starts the local dashboard by default (`--no-dashboard` turns it off, `--dashboard` is still accepted) and prints both the proxy and dashboard URLs. If the default dashboard port is busy it warns and keeps the proxy running. In an interactive terminal it opens the dashboard in your browser; `--no-open` or `KERA_NO_OPEN=true` skips that, as do CI and non-interactive runs. The new `kera restart` restarts running `kera listen` and `kera ui` instances with their saved settings, and `kera update` now points to it.
