# Kera Security Model

## Threat Model & Guardrails

1. **Network Exposure:** Kera binds to `127.0.0.1` by default so local traffic and webhook endpoints are not exposed to external networks.
2. **SSRF & Redirect Protection:** Phase 1 restricts `replay_request` strictly to the startup-configured target URL. Arbitrary hosts are rejected, redirects to untrusted destinations are blocked, and timeouts/size caps prevent resource exhaustion.
3. **Forwarding Loop Prevention:** Startup validates that the target URL does not resolve to Kera's own listener, and `x-kera-hop` headers prevent recursive proxy loops.
4. **Secret Redaction:** Sensitive headers (`authorization`, `cookie`, `set-cookie`, API keys) and secret-like fields (`password`, `token`, `secret`, `api_key`) are redacted centrally before reaching MCP tool outputs.
5. **Local Data Sensitivity:** Raw traffic in `~/.kera/` may contain sensitive development payloads. Users can clear stored data via `clear_traffic` or by deleting the local SQLite database.
