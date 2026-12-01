# Contributing to Kera

Thank you for your interest in contributing to **Kera**! Please follow these guidelines to keep the codebase clean, secure, and aligned with the current development milestone.

## Local Setup

1. Use **Node.js 22** (recommended) and the **pnpm** version pinned in `package.json`.
   If pnpm is unavailable and Corepack is installed, run `corepack enable pnpm`.
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Run the full verification suite:
   ```bash
   pnpm run check
   ```

## Development Expectations

- **Milestone Alignment:** Check [`docs/DESIGN.md`](docs/DESIGN.md) and [`docs/ROADMAP.md`](docs/ROADMAP.md) before opening a PR. Keep changes scoped to the active phase.
- **Core vs. Adapter Separation:** Business logic belongs in `packages/core/`. Keep `packages/mcp/` and `packages/cli/` focused on input validation and presentation.
- **Strict TypeScript & `stdout` Cleanliness:** Never use `any`, and never use `console.log` (all diagnostic logs must go to `stderr` via `console.error` so MCP `stdio` transport stays clean).
- **Tests & Docs:** Every behavior change or bug fix must include tests and corresponding updates to `README.md` or `docs/`.
- **Changesets:** Run `pnpm changeset` for a publishable change. Use `pnpm test` to run just the test suite.

## Pull Request Checklist

Use [`templates/PULL_REQUEST_CHECKLIST.md`](templates/PULL_REQUEST_CHECKLIST.md) before submitting your pull request.
