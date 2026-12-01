# Kera Product Roadmap

## Phase 1 — `kera-mcp` MCP Server (Complete)

- [x] **Milestone 0:** TypeScript ESM foundation, quality gates, CI, agent rules, skills, and design documentation
- [x] **Milestone 1:** Configuration validation & SQLite persistence with migrations and ring-buffer pruning
- [x] **Milestone 2:** Local HTTP reverse proxy & faithful byte/header capture
- [x] **Milestone 3:** Core query services, centralized redaction & LLM context compression
- [x] **Milestone 4:** Safe replay engine & JSON payload diff
- [x] **Milestone 5:** MCP `stdio` server & Phase 1 tool suite
- [x] **Milestone 6:** Detection for [eight webhook providers](PROVIDERS.md), replay warnings, debugging skill, and packed-package smoke tests

Phase 1 is complete and published as `kera-mcp@0.3.0` on npm.

## Phase 1.5 — Opt-In Tunnels, Claude Code Plugin, and MCP Listings (Complete)

- [x] **Milestone 7:** Cloudflare Quick Tunnel, `get_tunnel_url`, and Claude Code plugin packaging.
- [x] npm release `0.3.0` with tunneling and plugin support.
- [x] [Glama](https://glama.ai/mcp/servers/mcdavidobioha/kera) listing.
- [x] [Official MCP Registry](https://registry.modelcontextprotocol.io) listing as `io.github.mcdavidobioha/kera`.

Phase 1.5 is complete. Tunneling, `get_tunnel_url`, and the Claude Code plugin ship in
`kera-mcp@0.3.0`; the Glama and Official MCP Registry listings resolve to that release.

## Phase 2 — Standalone `kera` CLI (Complete)

- [x] Private shared core and independent `kera-terminal` and `kera-mcp` workspace packages.
- [x] `listen`, `tui`, `requests`, `inspect`, `replay`, and `clear` terminal commands.
- [x] Interactive live feed and scriptable JSON output.
- [x] Unified `kera` binary with `kera mcp` delegation to the MCP stdio server.

See the [CLI guide](CLI.md). CLI npm publication requires owner approval.

## Phase 3 — Kera Local Dashboard (Complete)

- [x] Local browser UI on a configurable loopback port (`kera ui` and `kera listen --dashboard`).
- [x] Live request stream, redacted inspection, original and edited replay, and JSON payload diffs.
- [x] Shared SQLite store with the CLI and MCP; assets ship in `kera-terminal`.

See the [dashboard guide](DASHBOARD.md). A hosted webhook relay for persistent public URLs
remains a separate roadmap item.
