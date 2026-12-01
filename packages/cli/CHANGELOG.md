# kera-terminal

## 0.4.0

### Minor Changes

- 5b2ffe5: Track active Kera instances and stop them gracefully with `kera status`, `kera stop`, and
  the MCP tools `get_status` and `stop_server`. Shutdown requests authenticate to the registered
  instance, protecting unrelated processes from stale or recycled PIDs.

### Patch Changes

- Updated dependencies [5b2ffe5]
  - kera-mcp@1.1.0

## 0.3.0

### Minor Changes

- 0ce4807: Ship the dashboard in the terminal package. The refreshed inspector adds theme switching,
  provider marks, pause and auto-scroll controls, payload search, keyboard navigation,
  redacted curl export, and inline and side-by-side diffs.

## 0.2.0

### Minor Changes

- edc7178: Set up cloudflared automatically when `--tunnel` is enabled. Kera uses an explicit
  `KERA_CLOUDFLARED_PATH` or a system executable first, then downloads and caches the
  native executable when needed. Installer output stays off MCP stdout.
- 9d8e2ab: Add `kera mcp` so the umbrella `kera-terminal` package owns the `kera` command across MCP,
  proxy, terminal, and dashboard modes. `kera-mcp` keeps its dedicated lightweight MCP entrypoint
  and library export, but its executable is now `kera-mcp` instead of the conflicting `kera` name.

### Patch Changes

- Updated dependencies [edc7178]
- Updated dependencies [9d8e2ab]
  - kera-mcp@1.0.0

## 0.1.0

### Minor Changes

- 04e81bb: Introduce the standalone Kera CLI and live terminal feed. Ship the same shared capture and replay engine in both npm packages.
