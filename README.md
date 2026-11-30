# Kera (`@kera/mcp`)

> **Your local webhook and network antenna for AI coding agents.**

Kera is a local-first HTTP reverse proxy, webhook receiver, request-capture store, and replay engine built in TypeScript. It sits between external services and your local application so both you and your AI coding assistant (Claude Code, Cursor, Windsurf, Cline) can inspect real HTTP traffic, diagnose failures, replay requests, and verify fixes—without leaving your editor.

---

## Project Status

- **Current Stage:** Milestone 2 — Local HTTP reverse proxy and byte-level SQLite capture
- **Phase 1 (`@kera/mcp`):** In active development (MCP server, local reverse proxy, SQLite capture store, safe redaction, and replay engine).
- **Phase 2 (`kera` CLI):** Planned — standalone terminal listener, live request stream, and replay commands sharing the same core engine.
- **Phase 3 (Kera Dashboard & Relay):** Planned — companion local browser UI and optional hosted webhook relay.

The local proxy is available through the [`startProxyServer` library API](docs/ARCHITECTURE.md#reverse-proxy-and-capture).
The MCP tools below describe the planned Phase 1 interface.

See [`docs/DESIGN.md`](docs/DESIGN.md) and [`docs/ROADMAP.md`](docs/ROADMAP.md) for the full implementation plan.

Once published, launch Kera with `npx @kera/mcp`, `pnpx @kera/mcp`, or `bunx @kera/mcp`.
See the [MCP setup guide](docs/MCP_SETUP.md) for the launch arguments.

---

## Planned Architecture

```text
External webhook / HTTP client
            |
            v
    Kera local listener (127.0.0.1)
            |
            v
       Proxy engine --------------> Configured local application
            |
            v
    Capture / normalization
            |
            v
       SQLite store (~/.kera/)
            |
            v
     Core service API
            |
     +------+------+
     |             |
     v             v
MCP adapter   Future adapters
 (Phase 1)    (CLI / Dashboard)
```

---

## Planned MCP Tools (Phase 1)

| Tool              | Purpose                                                                           |
| :---------------- | :-------------------------------------------------------------------------------- |
| `list_requests`   | List compact summaries of recent traffic filtered by status, provider, or path.   |
| `inspect_request` | Inspect a captured request/response exchange (redacted & compressed by default).  |
| `replay_request`  | Replay a stored request against the configured local target to verify code fixes. |
| `diff_payloads`   | Compare two JSON request payloads to spot added, removed, or changed fields.      |
| `clear_traffic`   | Clear stored traffic or prune entries older than a specified window.              |

---

## Development Setup

### Prerequisites

- **Node.js** 22 recommended for development; CI also tests Node 20.
- **pnpm**: use the exact version pinned in `package.json` (`corepack enable pnpm` if needed).

### Local Commands

```bash
# Install dependencies
pnpm install

# Run lint, format check, typecheck, tests, and production build
pnpm run check
```

---

## Privacy & Security

- **Local-First Storage:** Captured traffic is stored locally under `~/.kera/` in SQLite. No cloud account or external relay is required in Phase 1.
- **Safe by Default:** Kera binds exclusively to `127.0.0.1` by default, redacts sensitive headers/tokens (`Authorization`, `Cookie`, API keys, secrets) in MCP tool responses, and restricts replay destinations to your configured target.
- **Responsible Use:** Local traffic databases can contain sensitive development payloads. Clear captured traffic regularly and never commit `.db` files or real webhook payloads.

See [`SECURITY.md`](SECURITY.md) and [`docs/SECURITY.md`](docs/SECURITY.md) for details.

---

## Documentation

- [`docs/DESIGN.md`](docs/DESIGN.md) — Complete engineering design and implementation plan
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Module boundaries, request lifecycle, and core/adapter separation
- [`docs/SECURITY.md`](docs/SECURITY.md) — Threat model, SSRF/loop protections, and redaction policy
- [`docs/MCP_SETUP.md`](docs/MCP_SETUP.md) — Client setup guide for Claude Code, Cursor, Windsurf, and Cline
- [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) — Startup flags, environment variables, and limits
- [`docs/PROVIDERS.md`](docs/PROVIDERS.md) — Webhook provider detection and extension guide
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — Contributor workflow and testing strategy
- [`docs/GITHUB_PUBLISHING.md`](docs/GITHUB_PUBLISHING.md) — GitHub Actions release setup and npm provenance
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — Phased product roadmap
- [`AGENTS.md`](AGENTS.md) — Repository rules for AI coding agents
- [`skills/webhook-debugging/SKILL.md`](skills/webhook-debugging/SKILL.md) — Agent skill for disciplined webhook debugging

## License

[MIT](LICENSE)
