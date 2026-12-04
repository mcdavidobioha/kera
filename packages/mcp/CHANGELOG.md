# kera-mcp

## 1.4.2

### Patch Changes

- faf39fb: The dashboard stops its public-URL status polling when the page is closed, so a late or failed poll no longer tries to redraw a page that is gone.

## 1.4.1

### Patch Changes

- 2d79a4b: Declare all four MCP tool annotation hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on every tool, including the read-only ones, as some MCP directories require.

## 1.4.0

### Minor Changes

- fd1a7a1: Add an **Export…** menu to the dashboard request details: copy the capture as JSON, download it as `.json`, or download a curl script.
- 3dc4cd1: Add `delete_request` (preview, then delete one capture with `confirm: true`) and `export_request` (redacted curl command for one capture). `list_requests` now also filters by `method`, `since_minutes`, `failed`, and `search` (with optional `search_body`).

## 1.3.0

### Minor Changes

- 1c1edd7: Flag a request for your agent: the dashboard's Ask-your-agent panel gains a "Flag this request for my agent" checkbox. MCP `list_requests` now lists flagged captures first and every list item and `inspect_request` result carries a `flagged` field. The flag is stored with the capture and removed when the capture is deleted. This release upgrades the shared traffic database (schema version 2), so older Kera versions can no longer open it: update `kera-mcp` and `kera-terminal` together. Code that builds `KeraService` with its own repository object now needs a `setFlagged(id, flagged)` method.

## 1.2.0

### Minor Changes

- 853d456: Add a `failureHint` (error line and possible-cause JSON Pointers) to `inspect_request` and the dashboard inspection for failed captures, and add keyset paging (`before_timestamp`, `before_id`) and a stored `total` to the dashboard request list API.

### Patch Changes

- 8e319d5: Replace the `webhook-debugging` skill with a single `kera` skill that covers installation, tunnel setup, inspection, diffing, replay, and cleanup. In the Claude Code plugin it loads as `/kera:kera`.

## 1.1.3

### Patch Changes

- e817724: Decode gzip (`gzip` and `x-gzip`), deflate, and Brotli HTTP bodies for MCP, CLI, and dashboard inspection. Decompression is bounded before secret redaction, and the original captured bytes stay intact.

## 1.1.2

### Patch Changes

- 833bdb2: Use patched versions of Zod and the Hono Node adapter. Add `--help` and `-h` to the
  standalone `kera-mcp` executable, and keep standalone dashboard shutdown working after
  garbage collection.

## 1.1.1

### Patch Changes

- 5165ddf: Add an explicit `kera update` command for checking npm and upgrading global npm installs.
  Use `kera update --check` to compare versions without installing anything.
  Add `--version` and `-v` to the standalone `kera-mcp` executable.
- 1732255: Show the active tunnel in the dashboard when launched alongside the CLI proxy. Preserve
  partially uploaded bytes for debugging while requiring a body override to replay them.
  Sync security guidance and registry metadata with the shipped packages.
- ae07bb9: Make privacy and security guidance available from the npm READMEs. Fix the security links for
  `kera-mcp` and document local storage, deletion, and third-party data handling for `kera-terminal`.

## 1.1.0

### Minor Changes

- 5b2ffe5: Track active Kera instances and stop them gracefully with `kera status`, `kera stop`, and
  the MCP tools `get_status` and `stop_server`. Shutdown requests authenticate to the registered
  instance, protecting unrelated processes from stale or recycled PIDs.

## 1.0.0

### Major Changes

- 9d8e2ab: Add `kera mcp` so the umbrella `kera-terminal` package owns the `kera` command across MCP,
  proxy, terminal, and dashboard modes. `kera-mcp` keeps its dedicated lightweight MCP entrypoint
  and library export, but its executable is now `kera-mcp` instead of the conflicting `kera` name.

### Minor Changes

- edc7178: Set up cloudflared automatically when `--tunnel` is enabled. Kera uses an explicit
  `KERA_CLOUDFLARED_PATH` or a system executable first, then downloads and caches the
  native executable when needed. Installer output stays off MCP stdout.

## 0.3.1

### Patch Changes

- 04e81bb: Introduce the standalone Kera CLI and live terminal feed. Ship the same shared capture and replay engine in both npm packages.
