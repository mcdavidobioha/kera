# Kera terminal CLI

The `kera-cli` package provides `kera` and `kera-cli`. Run `npx -y kera-cli` once the package is
published. If you installed `kera-mcp` globally, use `kera-cli` to avoid the shared `kera` executable
name. Both packages use `~/.kera/traffic.db` by default (`KERA_DATA_DIR` selects another directory).

From a checkout:

```bash
pnpm install --frozen-lockfile
pnpm run build
node packages/cli/dist/index.js --help
```

## Commands

| Command                            | Options and behavior                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kera listen <target-port-or-url>` | Starts the proxy. A numeric target is shorthand for `http://127.0.0.1:<port>`. Use `--port <port>` (default `4000`), `--host <host>` (default `127.0.0.1`), and `--tunnel` (off by default).                                                                                                                                                                                            |
| `kera tui`                         | Watches the shared database without starting a proxy. Supply `--target <port-or-url>` or `KERA_TARGET_URL` to enable replay from the feed.                                                                                                                                                                                                                                              |
| `kera requests`                    | Newest first, `--limit <n>` (default `20`, maximum `1000`). Filter with `--status <code\|5xx>`, `--provider <name>`, and `--path <substring>`. Filters apply before the limit.                                                                                                                                                                                                          |
| `kera inspect <id>`                | Prints formatted capture metadata, redacted headers, timing, and body previews. `--raw` requests a larger bounded preview; it still redacts under the default policy.                                                                                                                                                                                                                   |
| `kera replay <id>`                 | Sends the capture once. Set `--target <port-or-url>` or `KERA_TARGET_URL` to the app you intend to test. `--body <json-or-file>` accepts inline JSON or an exact file (`@file` also works), within the replay byte limit. Repeat `--header <name:value>` for multiple values. Reports the original and replay status, JSON request-payload diff when available, and signature warnings. |
| `kera clear`                       | Deletes captured traffic after confirmation. `--older-than <minutes>` selects captures strictly older than that age; `--yes` skips the prompt and is required for noninteractive use.                                                                                                                                                                                                   |

`--help` (or `-h`) prints usage. `--version` (or `-v`) prints the CLI package version.
See [configuration](CONFIGURATION.md) for shared environment settings. Use a different listen
port for each simultaneously running proxy.

## Live feed

```bash
kera listen 3000
kera tui --target 3000
```

The terminal feed shows the UTC timestamp, method, status, duration, provider, request ID, and
path. Replays are marked. Narrow terminals abbreviate IDs and paths; use `requests --json`
for full values. `listen` starts with an empty feed; interactive `tui` shows recent stored traffic.
The feed refreshes from SQLite, so captures and replays from other processes appear too. Like the
database, the feed is bounded: it samples the latest 1,000 available rows, so captures evicted
before the next refresh may not appear.

- **`r`** selects the last failed capture; press **`y`** to confirm replay.
- **`c`** clears the screen while keeping stored captures.
- **`q`** or **Ctrl+C** quits and restores the terminal.

When output is redirected, captures are written as plain lines. With `--json`, both commands
use newline-delimited JSON (one summary for each new capture). Startup and tunnel diagnostics
are written to stderr. `--tunnel` requires `cloudflared` on `PATH` and a `127.0.0.1` listener.
The tunnel exposes the HTTP application proxy; see [public tunnel exposure](SECURITY.md#public-tunnels).

## Scripting

```bash
kera requests --status 5xx --limit 5 --json
kera inspect "$request_id" --raw --json
kera replay "$request_id" --target 3000 --body @fixture.json --json
kera clear --older-than 60 --yes --json
```

`requests --json` emits an array; `inspect`, `replay`, and `clear` emit a single result object.
Invalid input or a failed operation exits nonzero. A completed replay can return an upstream
error status (such as `500`); check `responseStatus` separately from `ok`. Replaying invokes
the upstream handler again. A changed signed webhook body is not re-signed.
