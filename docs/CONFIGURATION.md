# Configuration Reference

> **Status:** Planned for Milestone 1.

Kera will support configuration via CLI flags and environment variables:

- **Target URL** (required): Local application URL to forward traffic to (e.g., `http://127.0.0.1:3000`).
- **Bind Host & Port**: Defaults to `127.0.0.1:4000`.
- **Data Directory**: Defaults to `~/.kera/`.
- **Retention Limit**: Ring buffer max stored requests (default `1000`).
- **Body Capture Limit**: Maximum request/response body size captured in bytes.
- **Log Level**: Diagnostic verbosity written exclusively to `stderr`.
