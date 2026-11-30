<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logos/kera-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logos/kera-logo-light.svg" />
    <img alt="Kera — Local Webhook & Network Antenna for AI Coding Agents" src="assets/logos/kera-logo-dark.svg" width="320" />
  </picture>

  <h3>Your local webhook and network antenna for AI coding agents.</h3>
  <p>Capture, inspect, redact, and replay local HTTP traffic over MCP — without leaving your editor.</p>

  <p>
    <a href="https://www.npmjs.com/package/@kera/mcp"><img src="https://img.shields.io/npm/v/@kera/mcp?color=10B981&label=npm" alt="npm version" /></a>
    <a href="https://github.com/mcdavidobioha/kera/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/mcdavidobioha/kera/ci.yml?label=CI&color=10B981" alt="CI status" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D20-10B981" alt="Node.js >= 20" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981" alt="MIT License" /></a>
  </p>
</div>

---

## Why Kera?

When you build webhook handlers (Stripe, GitHub, Clerk, Shopify) with AI coding assistants like **Claude Code**, **Cursor**, or **Windsurf**, the debugging loop breaks down:

1. An external webhook or test request hits your local server and fails with a `500`.
2. Your AI agent cannot see the incoming HTTP headers, raw payload, or exact response.
3. You waste time manually re-triggering events or copy-pasting massive `curl` commands to test a fix.

**Kera closes that loop locally.** It sits transparently in front of your dev server, captures raw request/response bytes in SQLite, redacts secrets automatically, and gives your AI agent tools to inspect failures and replay requests after patching your code.

```text
External Webhook / HTTP Client
              │
              ▼
   Kera Listener (127.0.0.1:4000) ──────▶ Your Local App (localhost:3000)
              │
              ▼
   Local SQLite Store (~/.kera/)
              │
              ▼
   AI Coding Agent (MCP Tools: list, inspect, replay, diff, clear)
```

---

## Quickstart (10 Seconds)

**Current status: Milestone 5.** The library provides [local proxy and capture](docs/ARCHITECTURE.md#reverse-proxy-and-capture),
[redacted inspection](docs/ARCHITECTURE.md#core-services), and
[bounded replay and JSON payload comparison](docs/ARCHITECTURE.md#replay-and-payload-diffs).
The [MCP setup guide](docs/MCP_SETUP.md) shows how to run the built `stdio` server from a
checkout. The `npx` examples below apply once the package is published.

Point Kera at your local application port (for example, `http://localhost:3000`) inside your MCP client configuration. No account, API key, or global install required.

### Claude Code

```bash
claude mcp add kera -- npx -y @kera/mcp --target http://localhost:3000
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "kera": {
      "command": "npx",
      "args": ["-y", "@kera/mcp", "--target", "http://localhost:3000"]
    }
  }
}
```

### Windsurf (Cascade's **Open MCP config file**)

```json
{
  "mcpServers": {
    "kera": {
      "command": "npx",
      "args": ["-y", "@kera/mcp", "--target", "http://localhost:3000"]
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "kera": {
      "command": "npx",
      "args": ["-y", "@kera/mcp", "--target", "http://localhost:3000"]
    }
  }
}
```

Once connected, send webhooks or test HTTP requests to **`http://127.0.0.1:4000`** instead of port `3000`. Kera forwards every request transparently to your app while recording the exchange.

---

## Example Agent Workflow

Ask your AI coding assistant:

> _"Check the last failed webhook in Kera, find out why it returned 500, fix my route handler, and replay the request to verify."_

Your agent uses Kera's MCP tools in sequence:

1. **`list_requests`** (`status: 500`) — Finds the failed `POST /webhooks/stripe` (`invoice.payment_failed`) request.
2. **`inspect_request`** (`id: "req_..."`) — Reads the redacted headers, compressed JSON payload, and stack trace without leaking secrets into context.
3. **Code Fix** — Patches the null-pointer bug in your local handler.
4. **`replay_request`** (`id: "req_..."`) — Re-fires the exact captured HTTP bytes at `http://localhost:3000/webhooks/stripe` and confirms a `200 OK` response.

---

## Available MCP Tools

| Tool                  | Parameters                                         | Description                                                                                       |
| :-------------------- | :------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| **`list_requests`**   | `limit?`, `status?`, `provider?`, `path_contains?` | Lists compact summaries of recent captured HTTP requests.                                         |
| **`inspect_request`** | `id`, `raw?`                                       | Returns headers, payload, status, and timing for one exchange (redacted & compressed by default). |
| **`replay_request`**  | `id`, `override_body?`, `override_headers?`        | Replays a captured request against your configured local target and records the new result.       |
| **`diff_payloads`**   | `id_a`, `id_b`                                     | Compares two JSON request payloads and highlights added, removed, or changed fields.              |
| **`clear_traffic`**   | `older_than_minutes?`, `confirm?`                  | Previews the scope and deletes captures only with `confirm: true`.                                |

---

## Configuration & CLI Flags

| Flag                   | Environment Variable       | Default      | Description                                                     |
| :--------------------- | :------------------------- | :----------- | :-------------------------------------------------------------- |
| `--target <url>`       | `KERA_TARGET_URL`          | _(Required)_ | Upstream local application URL (e.g., `http://localhost:3000`). |
| `--port <number>`      | `KERA_LISTEN_PORT`         | `4000`       | Local port Kera listens on.                                     |
| `--host <addr>`        | `KERA_LISTEN_HOST`         | `127.0.0.1`  | Local bind address (localhost-only by default).                 |
| `--data-dir <path>`    | `KERA_DATA_DIR`            | `~/.kera`    | Directory for local SQLite storage (`traffic.db`).              |
| `--max-requests <n>`   | `KERA_MAX_STORED_REQUESTS` | `1000`       | Maximum requests kept in the transactional ring buffer.         |
| `--max-body-bytes <n>` | `KERA_MAX_BODY_BYTES`      | `1048576`    | Per-body capture limit in bytes (`1 MiB`).                      |
| `--log-level <lvl>`    | `KERA_LOG_LEVEL`           | `info`       | Diagnostic log level written strictly to `stderr`.              |

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for complete configuration details.

---

## Security & Privacy by Default

- **Local-First Storage:** All traffic is stored locally in `~/.kera/traffic.db` (`0600` permissions) — never sent to external servers.
- **Automatic Secret Redaction:** `Authorization`, `Cookie`, `Set-Cookie`, API keys, and sensitive JSON fields (`password`, `secret`, `token`) are redacted before reaching the LLM.
- **SSRF & Loop Guards:** Replays are strictly restricted to your configured target URL, and Kera blocks self-forwarding loops (`x-kera-hop`).
- **Protocol-Clean `stdio`:** All diagnostic logs write exclusively to `stderr` so MCP JSON-RPC messages on `stdout` are never corrupted.

Read [docs/SECURITY.md](docs/SECURITY.md) for the full threat model and responsible-use guidelines.

---

## Ecosystem Roadmap

Kera is built around a single decoupled core engine (`src/core/`) powering three progressive interfaces:

- **Phase 1 — `@kera/mcp` (Current):** Zero-config MCP stdio server for AI coding agents.
- **Phase 2 — `kera` CLI (Planned):** Standalone terminal listener (`kera listen 3000`), live TUI stream, and optional opt-in tunneling.
- **Phase 3 — Kera Dashboard (Planned):** Local browser UI (`localhost:4040`) for visual request inspection, JSON diffing, and one-click replay.

See [docs/ROADMAP.md](docs/ROADMAP.md) for detailed milestone tracking.

---

## Documentation

| Guide                                                  | Description                                                      |
| :----------------------------------------------------- | :--------------------------------------------------------------- |
| [docs/DESIGN.md](docs/DESIGN.md)                       | Engineering design, product phases, and technical specifications |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)           | Module boundaries, request lifecycle, and SQLite schema          |
| [docs/MCP_SETUP.md](docs/MCP_SETUP.md)                 | Detailed setup instructions for supported MCP clients            |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md)         | Flags, environment variables, storage paths, and limits          |
| [docs/PROVIDERS.md](docs/PROVIDERS.md)                 | Webhook provider detection (Stripe, GitHub) and extension guide  |
| [docs/SECURITY.md](docs/SECURITY.md)                   | Redaction policy, SSRF protections, and local data handling      |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)             | Local development setup, testing, and npm publishing workflow    |
| [docs/GITHUB_PUBLISHING.md](docs/GITHUB_PUBLISHING.md) | Repository governance, releases, and launch checklist            |
| [assets/README.md](assets/README.md)                   | Brand logos, icons, and monorepo asset guidelines                |

---

## Contributing & License

Contributions, bug reports, and new webhook provider integrations are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before submitting a pull request.

Released under the [MIT License](LICENSE).
