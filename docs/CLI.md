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

To try the CLI from source, see [Run Kera from a source checkout](DEVELOPMENT.md#run-kera-from-a-source-checkout).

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

`kera listen` also starts the dashboard and prints its loopback URL next to the proxy URL.
In an interactive terminal it opens the dashboard in your browser; pass `--no-open` (or set
`KERA_NO_OPEN=true`) to skip that, or `--no-dashboard` to run headless. `--dashboard` is still
accepted. If port `4040` is taken, Kera warns and keeps the proxy running. Use `kera ui` to
inspect the same captures without a proxy. See the [dashboard guide](DASHBOARD.md) for port
settings and replay controls.

## Commands

| Command                            | Options and behavior                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kera listen <target-port-or-url>` | Starts the proxy. A numeric target is shorthand for `http://127.0.0.1:<port>`. Use `--port <port>` (default `4000`), `--host <host>` (default `127.0.0.1`), and `--tunnel` (off by default). The dashboard starts too on `--ui-port` (default `4040`); `--no-dashboard` skips it, `--no-open` keeps it from opening a browser tab. `--dashboard` is still accepted.                     |
| `kera tui`                         | Watches the shared database without starting a proxy. Supply `--target <port-or-url>` or `KERA_TARGET_URL` to enable replay from the feed.                                                                                                                                                                                                                                              |
| `kera ui`                          | Serves the browser dashboard on `127.0.0.1:4040`. Use `--port`, `--ui-port`, or `KERA_UI_PORT` to change the port; supply `--target <port-or-url>` or `KERA_TARGET_URL` to enable replay.                                                                                                                                                                                               |
| `kera mcp`                         | Runs the MCP `stdio` server with JSON-RPC on `stdout` and diagnostics on `stderr`. Set `--target <url>` or `KERA_TARGET_URL`. Also accepts `--port`, `--host`, `--tunnel`, `--data-dir`, `--max-requests`, `--max-body-bytes`, and `--log-level`.                                                                                                                                       |
| `kera requests`                    | Newest first, `--limit <n>` (default `20`, maximum `1000`). Filter with `--status <code\|5xx>`, `--provider <name>`, and `--path <substring>`. Filters apply before the limit.                                                                                                                                                                                                          |
| `kera inspect <id>`                | Prints formatted capture metadata, redacted headers, timing, and body previews. `--raw` requests a larger bounded preview; it still redacts under the default policy.                                                                                                                                                                                                                   |
| `kera replay <id>`                 | Sends the capture once. Set `--target <port-or-url>` or `KERA_TARGET_URL` to the app you intend to test. `--body <json-or-file>` accepts inline JSON or an exact file (`@file` also works), within the replay byte limit. Repeat `--header <name:value>` for multiple values. Reports the original and replay status, JSON request-payload diff when available, and signature warnings. |
| `kera clear`                       | Deletes captured traffic after confirmation. `--older-than <minutes>` selects captures strictly older than that age; `--yes` skips the prompt and is required for noninteractive use.                                                                                                                                                                                                   |
| `kera status`                      | Lists active Kera instances, their URLs, PIDs, and uptime. Accepts `--json`.                                                                                                                                                                                                                                                                                                            |
| `kera stop`                        | Gracefully stops a registered instance. Select it with `--port` or `--pid`, or use `--all`. Accepts `--json`.                                                                                                                                                                                                                                                                           |
| `kera restart`                     | Restarts running `listen` and `ui` instances with their saved settings. Select with `--port` or `--pid`, or use `--all`. Accepts `--json`.                                                                                                                                                                                                                                              |
| `kera update`                      | Checks npm for a newer CLI release. `--check` reports versions without changing the install; `--yes` skips confirmation for global npm upgrades.                                                                                                                                                                                                                                        |

`--help` (or `-h`) prints usage. `--version` (or `-v`) prints the CLI package version.
Add `--json` to either to get an object with `help` or `version`.
See [configuration](CONFIGURATION.md) for shared environment settings. Use a different listen
port for each simultaneously running proxy.

## Update Kera

```bash
kera --version
kera update --check
kera update
kera update --yes
```

`kera update --check` reports the installed and latest published versions without installing
anything. `kera update` contacts the public npm registry with a five-second timeout, then
asks before running `npm install -g kera-terminal@latest` for a global npm installation.
Use `--yes` for an unattended upgrade. Other installations and one-off launchers such as
`npx`, pnpm, or Yarn get a manual command for their installation method.

An upgrade does not restart running processes. After updating, Kera tells you how many are
still running the old version; run `kera restart --all` to move them to the new one. Startup and MCP
sessions do not check for updates. Use `kera-mcp --version` (or `kera-mcp -v`) to print the
version of the standalone MCP package.

## Manage running instances

```bash
kera status
kera status --json
kera stop --port 4000
kera stop --pid 12345
kera stop --all
kera restart
kera restart --port 4000
kera restart --all
```

`status` lists running `listen`, `ui`, and MCP instances that use the same `KERA_DATA_DIR`.
`stop --port` matches either a proxy or a dashboard port. With no selector, `stop` proceeds
only if one instance is running. Use `--all` to stop multiple instances deliberately.

The dashboard's Session panel can stop the same instances with a **Stop** button; it uses the
same control channel as `kera stop`.

Kera asks the registered process to run its usual shutdown, which closes its listeners,
tunnel, and database. The command waits up to three seconds after requesting shutdown.
If the process is still draining, `stop` exits nonzero; it does not force-kill it. Captures
remain in the database. An unrelated process occupying a port will never be stopped.

`restart` stops a running `kera listen` or `kera ui` instance and starts a replacement in the
background with the same target, ports, host and dashboard settings, the tunnel as it is running now (on or off, including a change made from the dashboard's Public URL switch), and the same
data directory. Select instances like `stop` does (`--port`, `--pid`, `--all`; `--json`
prints `{ ok, results }`). It prints the new PID and the proxy, dashboard and tunnel URLs.
The replacement runs detached without a terminal, so it does not open a browser tab or show
the live feed; use `kera tui` for that. A target URL that contains credentials is not stored
by the registry, so such an instance must be restarted by hand, and settings that come from
other environment variables (for example `KERA_MAX_STORED_REQUESTS`) are taken from the shell
that runs `kera restart`. MCP servers are restarted by their MCP client, so `kera restart`
only reports a note when just MCP servers are running.

`status --json` returns `{ instances }`; each instance includes `tunnelState` (`idle`, `starting`, `active` or `failed`), which is `null` for an instance without tunnel control (MCP servers, `kera ui`, or a proxy that listens beyond `127.0.0.1`); `stop --json` returns `{ ok, results }`, with a
`stopped`, `timeout`, or `unavailable` state per matched PID. The instance registry lives
in `instances/` inside the Kera data directory.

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
applies to the MCP server. `--tunnel` requires a `127.0.0.1` listener. Kera sets up
`cloudflared` automatically; see [configuration](CONFIGURATION.md) for optional overrides.
The dashboard's Public URL switch can also start and stop this tunnel while `kera listen` runs,
without `--tunnel`, and `kera restart` keeps the tunnel as it is at that moment.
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

Replaying invokes the upstream handler again. Truncated or interrupted uploads require an
explicit `--body` override. A changed signed webhook body is not re-signed.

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
