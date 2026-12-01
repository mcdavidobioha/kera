---
name: engineering-workflow
description: Use when planning, implementing, debugging, refactoring, or reviewing non-trivial software changes in Kera. Guides codebase inspection, milestone discipline, incremental implementation, verification, and concise reporting.
---

# Engineering Workflow

Follow this workflow for non-trivial changes, feature additions, bug fixes, and refactors.

## 1. Understand Before Changing

1. Read `AGENTS.md`, `README.md`, and `docs/DESIGN.md` to confirm the active milestone and phase constraints.
2. Inspect the relevant source modules, tests, and configuration files before proposing or writing code.
3. Confirm existing conventions for module boundaries (`packages/core/` vs its adapters), error handling, redaction, and tests.
4. Identify hidden risks early:
   - Breaking MCP `stdout` protocol cleanliness (`console.log` leaks)
   - Breaking changes to MCP tool schemas or SQLite migrations
   - Security regressions (SSRF, secret exposure, infinite forwarding loops)

## 2. Plan Simply

For tasks spanning multiple files or changing behavior:

1. State the goal and non-goals clearly.
2. Keep the plan aligned with the active milestone only—do not pull future phases into current work.
3. Break work into small, verifiable steps.
4. Identify edge cases and failure modes before coding.

## 3. Implement Incrementally

1. Make small, focused, cohesive edits.
2. Keep functions and modules single-purpose.
3. Validate external inputs at boundaries (CLI flags, MCP tool args, HTTP headers/bodies, SQLite rows).
4. Do not swallow errors silently; preserve diagnostic context safely without leaking secrets.

## 4. Verify Changes

Before finishing any task:

1. Add or update unit/integration tests for new behavior and bug fixes.
2. Run `pnpm run check` (`lint`, `format:check`, `typecheck`, `test`, `build`).
3. Inspect the diff (`git status` / `git diff`) to confirm no stray files, secrets, `.db` files, or unrelated edits remain.

## 5. Report Clearly

Provide a concise summary covering:

- What changed and why
- Exact files modified or created
- Commands run and verification results
- Any remaining risks, assumptions, or follow-up items
