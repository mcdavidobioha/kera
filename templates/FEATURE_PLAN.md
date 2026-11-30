# Feature Plan: <Feature Name>

## Goal

Describe what this change enables and which milestone/phase it belongs to.

## Non-Goals

List what is explicitly out of scope for this change.

## Core vs. Adapter Impact

- **Core (`src/core/`):** Which domain modules change?
- **Adapter (`src/mcp/`):** Any new or updated MCP tool schemas?
- **Persistence (`src/core/db/`):** Any SQLite migration required?

## Security & Reliability Checks

- [ ] Inputs validated with Zod / strict narrowing
- [ ] Secrets redacted in agent-facing output and `stderr` logs
- [ ] Replay destination / SSRF / loop rules preserved
- [ ] MCP `stdout` remains strictly JSON-RPC clean

## Verification Plan

- Unit tests to add/update:
- Integration tests to add/update:
- Manual checks:
