# kera-terminal

## 0.8.2

### Patch Changes

- faf39fb: The dashboard stops its public-URL status polling when the page is closed, so a late or failed poll no longer tries to redraw a page that is gone.
- Updated dependencies [faf39fb]
  - kera-mcp@1.4.2

## 0.8.1

### Patch Changes

- Updated dependencies [2d79a4b]
  - kera-mcp@1.4.1

## 0.8.0

### Minor Changes

- fd1a7a1: Add an **Export…** menu to the dashboard request details: copy the capture as JSON, download it as `.json`, or download a curl script.

### Patch Changes

- Updated dependencies [fd1a7a1]
- Updated dependencies [3dc4cd1]
  - kera-mcp@1.4.0

## 0.7.1

### Patch Changes

- 1fede25: The control channel refuses a replayed request, tunnel control is offered only to a loopback proxy, an idle tunnel is reported as disabled instead of starting, and the Public URL switch keeps keyboard focus while it changes state.
- f55ed00: `kera restart` now keeps the public tunnel as it is running at that moment, including one turned on or off from the dashboard's Public URL switch.

## 0.7.0

### Minor Changes

- 4cde2f8: `kera listen` now starts the local dashboard by default (`--no-dashboard` turns it off, `--dashboard` is still accepted) and prints both the proxy and dashboard URLs. If the default dashboard port is busy it warns and keeps the proxy running. In an interactive terminal it opens the dashboard in your browser; `--no-open` or `KERA_NO_OPEN=true` skips that, as do CI and non-interactive runs. The new `kera restart` restarts running `kera listen` and `kera ui` instances with their saved settings, and `kera update` now points to it.
- 1c1edd7: Flag a request for your agent: the dashboard's Ask-your-agent panel gains a "Flag this request for my agent" checkbox. MCP `list_requests` now lists flagged captures first and every list item and `inspect_request` result carries a `flagged` field. The flag is stored with the capture and removed when the capture is deleted. This release upgrades the shared traffic database (schema version 2), so older Kera versions can no longer open it: update `kera-mcp` and `kera-terminal` together. Code that builds `KeraService` with its own repository object now needs a `setFlagged(id, flagged)` method.
- ac8c93e: The dashboard now has a Public URL switch. Turning it on (after a confirmation) starts the Cloudflare tunnel for a running `kera listen`, even from a standalone `kera ui` when exactly one `kera listen` is running; a warning bar stays up with a Turn off button while it is on. The first-run screen gains a Turn on public URL button. Starting and stopping go through the same authenticated control channel as `kera stop`, with a per-action proof. `kera restart` still restarts with the launch flags only, so a tunnel turned on from the dashboard is not carried over.
- ac8c93e: The dashboard's Session panel now lists the Kera processes running on this data directory (proxy, MCP servers and dashboards) with a confirmed Stop button each, shows the local proxy address, and shows how many requests are flagged for your agent. Stopping goes through the same authenticated control channel as `kera stop`. Code that builds `KeraService` with its own repository object now also needs a `countFlagged()` method.

### Patch Changes

- 2ebb08c: Dashboard: request tabs support arrow-key navigation, the filter popup and live toggle have accurate accessible names, a failed detail load retries when the same row is clicked again, rows sharing a page-boundary timestamp are no longer dropped, and Compare opens a replay as A with its original as B.
- Updated dependencies [1c1edd7]
  - kera-mcp@1.3.0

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
