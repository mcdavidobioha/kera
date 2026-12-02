# kera-terminal

## 0.6.0

### Minor Changes

- 395bd73: Redesign the local dashboard around the debugging journey. Each request opens with a plain-language outcome, a sent → caught → handled → result strip, the sender's payload and your app's answer side by side with a possible-cause highlight, and an Ask your agent prompt. Headers, query parameters, timing and raw bytes move under Advanced. The sidebar groups requests into Needs attention and Working with nested replays, a Filter menu and Load older. The header shows the address that can actually receive traffic, a Session panel manages stored traffic, and an empty store shows a first-run guide. The Paper theme, bundled fonts and icons, and a footer with the running version are included.
- 853d456: Add a `failureHint` (error line and possible-cause JSON Pointers) to `inspect_request` and the dashboard inspection for failed captures, and add keyset paging (`before_timestamp`, `before_id`) and a stored `total` to the dashboard request list API.

### Patch Changes

- Updated dependencies [853d456]
- Updated dependencies [8e319d5]
  - kera-mcp@1.2.0

## 0.5.3

### Patch Changes

- e817724: Decode gzip (`gzip` and `x-gzip`), deflate, and Brotli HTTP bodies for MCP, CLI, and dashboard inspection. Decompression is bounded before secret redaction, and the original captured bytes stay intact.
- Updated dependencies [e817724]
  - kera-mcp@1.1.3

## 0.5.2

### Patch Changes

- 31e5f31: Restore dashboard loading, show the incoming request in Payload and the upstream status
  and body in Response, and keep the live list current for captures and replays from the
  dashboard's process or another Kera process sharing the same SQLite store.

## 0.5.1

### Patch Changes

- 833bdb2: Use patched versions of Zod and the Hono Node adapter. Add `--help` and `-h` to the
  standalone `kera-mcp` executable, and keep standalone dashboard shutdown working after
  garbage collection.
- Updated dependencies [833bdb2]
  - kera-mcp@1.1.2

## 0.5.0

### Minor Changes

- 5165ddf: Add an explicit `kera update` command for checking npm and upgrading global npm installs.
  Use `kera update --check` to compare versions without installing anything.
  Add `--version` and `-v` to the standalone `kera-mcp` executable.

### Patch Changes

- 1732255: Show the active tunnel in the dashboard when launched alongside the CLI proxy. Preserve
  partially uploaded bytes for debugging while requiring a body override to replay them.
  Sync security guidance and registry metadata with the shipped packages.
- ae07bb9: Make privacy and security guidance available from the npm READMEs. Fix the security links for
  `kera-mcp` and document local storage, deletion, and third-party data handling for `kera-terminal`.
- Updated dependencies [5165ddf]
- Updated dependencies [1732255]
- Updated dependencies [ae07bb9]
  - kera-mcp@1.1.1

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
