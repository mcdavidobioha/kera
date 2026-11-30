# Pull Request Checklist

- [ ] Change stays strictly within the active milestone and phase scope
- [ ] Core logic lives in `src/core/` and MCP handlers remain thin adapters
- [ ] No `any` types or `console.log` statements introduced
- [ ] Raw request bytes and multi-value headers (`set-cookie`) are preserved accurately
- [ ] Sensitive headers, tokens, and fields are redacted in agent-facing output
- [ ] Unit and integration tests added/updated and passing (`pnpm test`)
- [ ] Lint, formatting, type-check, and build pass (`pnpm run check`)
- [ ] Relevant documentation (`README.md`, `docs/`) updated
