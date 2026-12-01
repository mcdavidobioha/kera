# Kera terminal CLI

The `kera-terminal` package owns the `kera` command for the terminal, dashboard, and MCP
modes. Both the CLI and MCP server use `~/.kera/traffic.db` by default (`KERA_DATA_DIR` selects
another directory).

## Installation

Install the terminal CLI from npm:

```bash
npm install -g kera-terminal
kera --help
```

If another package already owns the global `kera` command, use
`npx --yes --package=kera-terminal -- kera` in place of `kera`.

To try the CLI from source, run this from the repository root in Bash or Zsh:

```bash
pnpm install --frozen-lockfile
pnpm run build
alias kera="node \"$PWD/packages/cli/dist/index.js\""
kera --help
```

Set the alias in each terminal where you want to use the local build. The same alias exposes
the MCP server through `kera mcp --target 3000`.

### npm install-script warning

If npm warns that `better-sqlite3` is not covered by `allowScripts`, it is referring
to the install script that downloads or builds the native SQLite binding. On npm
versions that print this warning, the script still runs by default unless your
configuration blocks it. If `kera requests --json` works, no reinstall is needed.

To explicitly approve only this dependency for a global install or a one-off run:

```bash
npm install -g --allow-scripts=better-sqlite3 kera-terminal
npx --yes --allow-scripts=better-sqlite3 --package=kera-terminal -- kera requests --json
```

## Capture your first request

1. Start your development app on port `3000`. In a separate terminal, start Kera:

   ```bash
   kera listen 3000
   ```

2. Send a test request to `http://127.0.0.1:4000` using a path your app handles, such as
   `/webhooks/example`.

3. In another terminal, list the captures:

   ```bash
   kera requests --limit 5 --path /webhooks/example
   ```

4. Copy an ID from the output and inspect it:

   ```bash
   kera inspect '<capture-id>'
   ```

To use a different local listener port, run `kera listen http://127.0.0.1:3000 --port 4100`
and send requests to port `4100`. For an external webhook, run `kera listen 3000 --tunnel`
and append your webhook path to the printed HTTPS URL. Use `kera tui --target 3000` to
watch traffic from an already running MCP or CLI listener in a separate terminal.

Use `kera ui` to inspect the same captures in a browser, or `kera listen 3000 --dashboard`
to launch the proxy and dashboard together. Open the printed loopback URL. See the
[dashboard guide](DASHBOARD.md) for port settings and replay controls.

## Commands

| Command                            | Options and behavior                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kera listen <target-port-or-url>` | Starts the proxy. A numeric target is shorthand for `http://127.0.0.1:<port>`. Use `--port <port>` (default `4000`), `--host <host>` (default `127.0.0.1`), and `--tunnel` (off by default).                                                                                                                                                                                            |
| `kera tui`                         | Watches the shared database without starting a proxy. Supply `--target <port-or-url>` or `KERA_TARGET_URL` to enable replay from the feed.                                                                                                                                                                                                                                              |
| `kera ui`                          | Serves the browser dashboard on `127.0.0.1:4040`. Use `--port`, `--ui-port`, or `KERA_UI_PORT` to change the port; supply `--target <port-or-url>` or `KERA_TARGET_URL` to enable replay.                                                                                                                                                                                               |
| `kera mcp`                         | Runs the MCP `stdio` server with JSON-RPC on `stdout` and diagnostics on `stderr`. Requires `--target <port-or-url>`; accepts `--port`, `--host`, `--tunnel`, `--data-dir`, `--max-requests`, `--max-body-bytes`, and `--log-level`.                                                                                                                                                    |
| `kera requests`                    | Newest first, `--limit <n>` (default `20`, maximum `1000`). Filter with `--status <code\|5xx>`, `--provider <name>`, and `--path <substring>`. Filters apply before the limit.                                                                                                                                                                                                          |
| `kera inspect <id>`                | Prints formatted capture metadata, redacted headers, timing, and body previews. `--raw` requests a larger bounded preview; it still redacts under the default policy.                                                                                                                                                                                                                   |
| `kera replay <id>`                 | Sends the capture once. Set `--target <port-or-url>` or `KERA_TARGET_URL` to the app you intend to test. `--body <json-or-file>` accepts inline JSON or an exact file (`@file` also works), within the replay byte limit. Repeat `--header <name:value>` for multiple values. Reports the original and replay status, JSON request-payload diff when available, and signature warnings. |
| `kera clear`                       | Deletes captured traffic after confirmation. `--older-than <minutes>` selects captures strictly older than that age; `--yes` skips the prompt and is required for noninteractive use.                                                                                                                                                                                                   |

`--help` (or `-h`) prints usage. `--version` (or `-v`) prints the CLI package version.
Add `--json` to either to get an object with `help` or `version`.
See [configuration](CONFIGURATION.md) for shared environment settings. Use a different listen
port for each simultaneously running proxy.

## Live feed

Start your own listener with `kera listen 3000`. To watch an existing listener instead,
run this in another terminal:

```bash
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
are written to stderr. `kera listen` enables tunneling only with `--tunnel`; `KERA_TUNNEL`
applies to the MCP server. `--tunnel` requires `cloudflared` on `PATH` and a `127.0.0.1` listener.
The tunnel exposes the HTTP application proxy; see [public tunnel exposure](SECURITY.md#public-tunnels).

## Inspect and replay a capture

Replace `<capture-id>` with the ID from `kera requests`:

```bash
request_id='<capture-id>'
kera requests --status 5xx --provider stripe --path /webhooks --limit 10
kera inspect "$request_id"
kera inspect "$request_id" --raw
kera replay "$request_id" --target 3000
```

To test a JSON change or load a replacement from a file, use a development target and run
one of these commands:

```bash
kera replay "$request_id" --target 3000 \
  --body '{"type":"demo.updated"}' --header 'Content-Type: application/json'
kera replay "$request_id" --target http://127.0.0.1:3000 --body @fixture.json
```

Replaying invokes the upstream handler again. A changed signed webhook body is not re-signed.

## Clear captures

```bash
kera clear --older-than 60        # Prompts before deleting matching captures
kera clear --older-than 60 --yes  # Deletes matching captures without prompting
```

Omitting `--older-than` selects **all** captures in the shared database. To clear only the
live terminal screen, press **`c`**.

## Scripting

Run the listener in a separate terminal to stream one JSON object per new capture:

```bash
kera listen 3000 --json
```

Run these commands for one result per invocation:

```bash
kera requests --status 5xx --limit 5 --json    # One JSON array
kera inspect "$request_id" --raw --json
kera replay "$request_id" --target 3000 --json
kera clear --older-than 60 --yes --json
```

`requests --json` emits an array; `inspect`, `replay`, and `clear` emit a single result object.
Invalid input or a failed operation exits nonzero. A completed replay can return an upstream
error status (such as `500`); check `responseStatus` separately from `ok`.
