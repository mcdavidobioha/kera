# Kera Product Roadmap

## Phase 1 — `kera-mcp` MCP Server (Complete)

- [x] **Milestone 0:** TypeScript ESM foundation, quality gates, CI, agent rules, skills, and design documentation
- [x] **Milestone 1:** Configuration validation & SQLite persistence with migrations and ring-buffer pruning
- [x] **Milestone 2:** Local HTTP reverse proxy & faithful byte/header capture
- [x] **Milestone 3:** Core query services, centralized redaction & LLM context compression
- [x] **Milestone 4:** Safe replay engine & JSON payload diff
- [x] **Milestone 5:** MCP `stdio` server & Phase 1 tool suite
- [x] **Milestone 6:** Detection for [eight webhook providers](PROVIDERS.md), replay warnings, debugging skill, and packed-package smoke tests

Phase 1 is complete. npm publication and a public GitHub release require owner approval.

## Phase 1.5 — Opt-In Tunnels and Claude Code Plugin

- [x] **Milestone 7:** Cloudflare Quick Tunnel, `get_tunnel_url`, and Claude Code plugin packaging.

Milestone 7 is implemented and queued for npm version `0.3.0`. The published `0.2.0` package
contains Phase 1 only.

## Phase 2 — Standalone `kera` CLI (Planned)

- Terminal commands (`kera listen`, `kera requests`, `kera inspect`, `kera replay`, `kera clear`) backed by Phase 1 core modules.
- Live terminal request streaming.

## Phase 3 — Kera Dashboard & Optional Relay (Planned)

- Local browser UI on a configurable port for visual inspection, payload diffs, and one-click replay.
- Optional hosted webhook relay for persistent public URLs.
