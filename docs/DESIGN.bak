# Kera — Engineering Design & Implementation Plan

**Working name:** Kera  
**Package (Phase 1):** `@kera/mcp` _(pre-approved fallbacks: `@kera-dev/mcp`, `kera-mcp` if `@kera` npm org handle is unavailable)_  
**Tagline:** Your local webhook and network antenna for AI coding agents.  
**Primary language:** TypeScript  
**Initial distribution:** npm / `npx`

**Status:** Implemented through Milestone 3 (core services, redaction, and context compression)

---

## 1. Product vision

Kera is a local-first HTTP reverse proxy, webhook receiver, request-capture store, and replay engine. It sits between external services and a developer's local application so developers and AI coding agents can inspect real HTTP traffic, understand failures, replay requests, and verify fixes.

The first release is an MCP server that can be connected to AI coding assistants such as Claude Code, Cursor, Windsurf, and Cline. Later releases expose the same core engine through a standalone CLI and a browser dashboard.

### Core user journey

1. A developer starts Kera and points a webhook provider or test client at its local listening endpoint.
2. Kera forwards the incoming request to the configured local application.
3. Kera captures the request and resulting response, preserving the original request bytes.
4. An MCP client asks Kera to list and inspect captured requests.
5. The developer or AI agent diagnoses the failure and makes a code change.
6. Kera replays the captured request against the configured target.
7. The developer or AI agent compares the original and replayed outcomes to verify the fix.

### Product principles

- **Local-first:** traffic capture and storage work locally without a hosted account.
- **Zero-config where possible:** a sensible default workflow should be easy to start.
- **One core, multiple interfaces:** MCP, CLI, and dashboard are adapters over shared core services.
- **Faithful capture:** preserve raw request bytes and relevant HTTP metadata.
- **Safe by default:** redact secrets in agent-facing output and guard replay destinations.
- **Useful to humans and agents:** MCP is the first interface, not a reason to make the core inaccessible to normal developers.
- **Incremental delivery:** prove capture, forwarding, persistence, and replay before adding advanced intelligence.

---

## 2. Product phases

### Phase 1 — `@kera/mcp` (build first)

A local MCP server distributed through npm and launched with `npx @kera/mcp`.

Scope:

- HTTP reverse proxy from a local Kera port to a developer-configured target.
- Request and response capture.
- SQLite persistence in a user-owned Kera data directory.
- MCP stdio server.
- Tools to list, inspect, replay, compare, and clear captured traffic.
- Safe-by-default output redaction.
- Basic context compression for large request/response payloads.
- Initial provider detection for Stripe and GitHub.
- Tests, documentation, package build, and clean-environment smoke test.

**Phase 1 success condition:** an MCP-capable coding agent can inspect a real captured webhook, identify the response/failure, replay the request after a code fix, and inspect the new result.

### Phase 2 — Standalone Kera CLI

Expose the same core engine through a terminal interface:

- `kera listen <target-port>`
- `kera requests`
- `kera inspect <request-id>`
- `kera replay <request-id>`
- `kera clear`

Do not implement a separate proxy, database, or replay engine for the CLI. Reuse Phase 1 core modules.

### Phase 3 — Companion dashboard and optional relay

Add a local browser dashboard, initially served on a configurable local port, plus optional hosted relay for stable public webhook URLs. Do not introduce cloud accounts, hosted persistence, multi-user auth, or a mandatory external service into Phase 1.

---

## 3. Architecture

### Architectural shape

```text
External webhook / HTTP client
            |
            v
    Kera local listener
            |
            v
       Proxy engine --------------> Configured local application
            |
            v
    Capture / normalization
            |
            v
       SQLite store
            |
            +------------------+
            |                  |
            v                  v
       Replay engine      Query services
            |                  |
            +---------+--------+
                      |
               Core service API
                      |
          +-----------+-----------+
          |                       |
          v                       v
     MCP adapter             Future adapters
     (Phase 1)             CLI / Dashboard
```

### Core boundaries

Phase 1 uses a single package. Startup configuration lives in `src/config/`, shared logic in
`src/core/`, and the MCP adapter in `src/mcp/`. See [Architecture](ARCHITECTURE.md) for the
workspace layout planned for later phases.

- `src/config/`: parse and validate startup configuration; resolve data directory; reject self-loop targets.
- `proxy`: accept incoming HTTP requests, enforce `x-kera-hop` loop detection, and forward to the configured target.
- `capture`: coordinate capture of request and response metadata, normalized lowercase multi-value headers, and raw bytes.
- `db`: own SQLite connection, schema migrations, and persistence queries.
- `replay`: replay stored requests, apply explicit overrides, and enforce destination safety.
- `providers`: identify known webhook formats and implement provider-specific signature helpers.
- `redaction`: redact secrets from agent-facing and human-readable output.
- `compression`: reduce verbose payloads while preserving useful debugging information.
- `services`: expose application-level operations to interface adapters.
- `mcp`: define MCP tools and map validated tool inputs to core services.

MCP tool handlers must not contain proxy, SQL, replay, provider, or redaction business logic. They should validate inputs, call core services, and format results.

---

## 4. Phase 1 functional requirements

### 4.1 Startup and configuration

Support configuring:

- Target application URL or host/port.
- Kera listening host and port (default `127.0.0.1`).
- Data directory (default `~/.kera/` with restrictive permissions where supported).
- Maximum stored request count (default `1000`).
- Request and response body capture limits.
- Optional log level (`stderr` only).

**Startup & concurrency safeguards:**

- Reject startup immediately if the configured target host/port resolves to Kera's own listening socket (preventing infinite forwarding loops).
- If the listening port is already bound (`EADDRINUSE`), fail fast with a clear, actionable `stderr` message explaining how to change `KERA_LISTEN_PORT`.

### 4.2 Reverse proxy and capture

For each incoming request:

1. Check for `x-kera-hop` loop header; abort with `508 Loop Detected` if present.
2. Record a request ID and timestamp.
3. Capture method, path, raw query string, normalized lowercase headers (`Record<string, string | string[]>` so multi-value headers like `set-cookie` are preserved faithfully), and raw body bytes (`Uint8Array`).
4. Forward the request to the configured target with `x-kera-hop: 1` and proper hop-by-hop header handling.
5. Capture response status, normalized response headers, response body (subject to configured limits), and elapsed time.
6. Persist the completed exchange without letting a database write error hang or corrupt the upstream HTTP response.
7. Return the upstream response to the caller without unintended changes.

### 4.3 Persistence

Use SQLite with versioned migrations and indexes on timestamp, status, provider, and path. Prune stored records transactionally using a configurable ring buffer (default `1,000` requests, counting both completed exchanges and failed proxy attempts).

### 4.4 MCP tools

| Tool              | Inputs                                             | Behavior                                                                                      |
| :---------------- | :------------------------------------------------- | :-------------------------------------------------------------------------------------------- |
| `list_requests`   | `limit?`, `status?`, `provider?`, `path_contains?` | Return compact summaries of recent captured traffic.                                          |
| `inspect_request` | `id`, `raw?`                                       | Return one request/response exchange, redacted by default.                                    |
| `replay_request`  | `id`, `override_body?`, `override_headers?`        | Replay a captured request against the configured target, subject to safety checks.            |
| `diff_payloads`   | `id_a`, `id_b`                                     | Compare two request payloads and report added, removed, or changed JSON keys.                 |
| `clear_traffic`   | `older_than_minutes?`                              | Delete all traffic or traffic older than the supplied age, with clear confirmation semantics. |

### 4.5 Replay behavior & loop prevention

- Use the configured target as the sole destination in Phase 1.
- Preserve method, path, query, and body unless overridden; regenerate stale `host` and `content-length` headers and strip hop-by-hop headers.
- Attach `x-kera-hop: 1` and verify target host/port does not point back to Kera's listener.
- Record the replay as a distinct exchange linked to `original_request_id`.
- Never claim a replay succeeded until the upstream response is actually received.

### 4.6 Provider detection and signatures

Implement an extensible `WebhookProvider` interface with initial detection for **Stripe** (`stripe-signature`) and **GitHub** (`x-github-event`). Only add cryptographic signature re-signing once verified against official provider test vectors; otherwise warn when a replayed signed body is modified without re-signing support.

---

## 5. Security and privacy requirements

- **Redaction:** Centralize redaction of `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, API key headers, secret query params, and secret JSON keys (`password`, `secret`, `token`, `api_key`) in normal MCP output.
- **SSRF Protection:** Restrict replay to the configured target in Phase 1; validate protocol, resolved IP addresses (blocking unauthorized private/link-local/metadata ranges), DNS rebinding, redirects, timeouts, and payload limits.
- **Network Exposure:** Bind to `127.0.0.1` by default; no automatic public tunnels in Phase 1.
- **MCP `stdio` Isolation:** Reserve `stdout` exclusively for MCP JSON-RPC frames; emit all logs to `stderr`.

---

## 6. Context compression

Presentation-only layer (never mutates raw stored bytes) applied after redaction: keeps high-signal headers, removes boilerplate browser/transport headers, summarizes HTML error pages, and truncates oversized bodies and arrays with explicit metadata. Bounded `raw: true` inspection skips header filtering and HTML summarization and redacts by default. See [Core services](ARCHITECTURE.md#core-services) for response shapes and limits.

---

## 7. Implementation milestones

- **Milestone 0:** Repository foundation, strict ESM TypeScript setup, quality scripts, CI, agent rules, skills, and docs skeleton.
- **Milestone 1:** Configuration validation, `~/.kera/` data directory, SQLite migrations, repository, and retention pruning.
- **Milestone 2:** Reverse proxy listener, loop protection, raw byte/header capture, and error/limit handling.
- **Milestone 3:** Core query services, centralized redaction, and context compression.
- **Milestone 4:** Replay engine, destination guard, and JSON payload diff.
- **Milestone 5:** MCP `stdio` server and all 5 Phase 1 tools.
- **Milestone 6:** Stripe/GitHub provider detection, end-to-end smoke tests, and release verification.
