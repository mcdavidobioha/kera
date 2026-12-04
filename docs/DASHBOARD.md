# Kera local dashboard

The dashboard server and browser assets ship inside `kera-terminal`. Install the package,
start your development app on port `3000`, then start the Kera proxy. The dashboard starts
with it and opens in your browser:

```bash
npm install -g kera-terminal
kera listen 3000
```

Send traffic through the proxy at `http://127.0.0.1:4000` and use the dashboard at
**http://127.0.0.1:4040**. Add `--no-dashboard` to run the proxy without it, and `--no-open`
(or `KERA_NO_OPEN=true`) to start the dashboard without opening a browser tab. A tab opens
only from an interactive terminal; CI, pipes and `kera restart` never open one. If port
`4040` is already in use, `kera listen` prints a warning and keeps the proxy running; pass
`--ui-port` to choose another port, which then must be free. To browse existing traffic or
watch another CLI or MCP process, start just the dashboard:

```bash
kera ui
kera ui --port 4140 --target 3000
kera listen 3000 --ui-port 4140
```

Both commands share `~/.kera/traffic.db` by default. Set the same `KERA_DATA_DIR`
in each process when using a different store. `KERA_UI_PORT` sets the dashboard
port for either command; the explicit flag wins (`--port` or `--ui-port` for
`kera ui`; `--ui-port` for `kera listen`). The dashboard always binds
to `127.0.0.1`. In standalone mode, set `--target` or `KERA_TARGET_URL` to enable
replay; if a separate local proxy uses a custom port, set `KERA_LISTEN_PORT` to
that port so core replay excludes it.

Use `kera stop --port 4040` to stop a registered dashboard on the default port. If the
dashboard shares a `kera listen` process, this also stops that process's proxy. Use
`kera restart` to restart a running `kera listen` or `kera ui` with its saved settings.

## The layout

- **Header:** the Kera mark, the address pill, the Session button and the theme button. The pill
  shows the one address that can work. With no tunnel it reads **Local only**, the local proxy
  address with a copy button, and `→ your app :<port>`. While a tunnel is on it turns mint, shows
  **Public** and the public URL with a copy button, and moves the local address into the Session
  panel. When the dashboard can control the tunnel, the pill ends with a **Public URL** switch.
  Turning it on asks first ("Anyone with the link can call every route of your app through
  Kera."), shows **Starting…** while the tunnel comes up (the first run may download
  `cloudflared`), then the public URL. A warning bar under the header stays up while the tunnel
  is on, with a **Turn off** button and where to paste the URL and your route. A standalone
  `kera ui` can control the tunnel only when exactly one `kera listen` is running; with none or
  several it shows no switch, and without a proxy it shows only your app's address. The theme
  button cycles **Light**, **Dark** and **System**; the browser remembers the choice.
- **Session panel** (the server icon): **Running now** lists the Kera processes registered in this
  data directory (the proxy, MCP servers and dashboards), each with a **Stop** button. The Proxy
  row shows the local address for curl and tools on this machine, with a copy button. Stop asks
  for confirmation first; stopping an MCP server warns that your editor loses its Kera tools until
  it restarts the server, and stopping the process that serves this page replaces the panel with
  "Kera stopped. Start it again with kera listen or kera ui." If a process accepts the stop but is
  still shutting down, or cannot be reached, the panel says so and keeps the row. The panel
  fetches the list when it opens and does not poll. Below it: how many captures are stored and
  how many Kera keeps, how many are flagged for your agent (hidden at zero), the data directory,
  and **Clear traffic…**, which asks for confirmation before deleting every capture from the
  shared database. Without process support (library use) the Running now section stays hidden.
- **Footer:** the running Kera version, MIT License, a link to the README, the issue tracker and
  the GitHub repository. The dashboard serves its own fonts and icons and makes no external requests.
- **First run:** while the store is empty the page shows **Waiting for your first request** with
  three ways to send one: from Stripe, GitHub and other services (a **Turn on public URL** button
  when the tunnel can be controlled, with `kera listen <port> --tunnel` as the alternative and a
  warning that anyone can then call every route), from this
  computer (the local address and a curl command), and a note that the list updates live. The page
  switches to the inspector when the first capture arrives.
- **Narrow windows:** below 1100 px the two body panels stack. Below 820 px the request list sits
  above the detail and can be collapsed with **Hide list**.

## Control the live feed

Captures and replays in the dashboard's own process appear as soon as they are saved.
The dashboard checks the shared SQLite store every 250 ms for writes from separate
`kera listen` or `kera-mcp` processes.

- The sidebar groups requests by their latest attempt: **Needs attention** (4xx, 5xx or no
  response) and **Working** (1xx–3xx). The **All**, **Needs attention** and **Working** tabs show
  counts. A replay nests under its original as a quiet line such as "Replayed once · still
  failing"; an original whose latest replay succeeded moves to **Working**. A replay whose
  original is not loaded shows as its own row labelled "Replay of `<short id>`".
- Each row shows a status mark (dot for 5xx or no response, square for 4xx, ring for success),
  the name, the status code and the time. Recognized webhooks read "Stripe · payment failed";
  other traffic reads `METHOD /path`.
- **Filter** holds the provider, an exact status family (2xx to 5xx or no response), **Replays
  only** and **Auto-scroll**. Search by path, ID, method, provider, event type, or a substring in
  the redacted request body preview. Body search covers complete textual captures up to 64 KiB
  and searches the first 16 KiB of the redacted preview.
- The list loads the newest 1,000 captures. When more are stored, **Load older** (or scrolling to
  the end of the list) fetches the next page, and counts show a `+` until everything is loaded.
- The pause button next to the event count holds the visible list and counts incoming captures
  and replays ("Paused · 3 new") until you resume. **Auto-scroll** follows the newest capture.

| Shortcut                  | Action                                                                      |
| ------------------------- | --------------------------------------------------------------------------- |
| `/`, `⌘K`, or `Ctrl+K`    | Focus search                                                                |
| `j` / `↓`, `k` / `↑`      | Select the next or previous request                                         |
| `r`                       | Replay the selected request                                                 |
| `c`                       | Copy the selected request as curl                                           |
| `a`                       | Show or hide Advanced                                                       |
| `Esc`                     | Close the active editor, comparison, or inspector                           |
| `←` / `→`, `Home` / `End` | Move between the All, Needs attention and Working tabs (with a tab focused) |

## Debug an exchange

1. Select a row. The top card shows the method, full path (with a copy button), time, duration
   and short ID, then what happened in plain words: **Your app crashed on this request**, **Your
   app rejected this request**, **Kera couldn't reach your app**, or **Your app handled this
   request**. Four steps follow: who sent it, that Kera saved it with secrets hidden, how your app
   handled it, and the result. For failures, the result step repeats your app's error line.
2. **What <sender> sent** shows the incoming request body and **What your app answered** shows
   the upstream body, each with its size and format and its own copy button. When your app's error
   mentions reading a property of null, or names a key that appears in the request, the matching
   value is outlined and a "Possible cause" line explains it. This is a heuristic over untrusted
   captured data, never a verdict. For no response, the answer panel shows the connection error.
3. **Advanced** (closed by default; `a` toggles it and Kera remembers the state) holds
   **Headers** (request and response, with redacted values shown as **Hidden**), **Query
   params**, **Timing** and **Raw**. **Raw** loads a larger bounded preview. It stays redacted
   unless `KERA_REDACTION_POLICY=allow-unredacted-raw` was configured at startup.
4. Use **Replay request** to send the stored bytes once, or **Edit and replay** to replace or
   remove the body and override selected headers. A body pasted from a preview may be redacted,
   abbreviated, or reformatted. Replaying invokes the upstream handler again. A truncated or
   interrupted upload requires an explicit body override. Changing a signed payload may
   invalidate its signature. Without a target both buttons are disabled; set `--target` or
   `KERA_TARGET_URL`.
5. **Ask your agent** reveals a short prompt that names the request ID and what to do. Copy it
   into your coding agent; Kera's MCP tools do the rest. Nothing is sent from the dashboard.
   Tick **Flag this request for my agent** to mark it: MCP `list_requests` then lists flagged
   captures first with `flagged: true`, and `inspect_request` reports the flag. Untick to
   remove it. The agent can read flags but never set them, and deleting a capture (clear
   traffic, age cleanup or retention) deletes its flag. A replay of a flagged capture is not
   flagged. The first release with flags upgrades the shared database; update `kera-mcp` and
   `kera-terminal` together, because older versions cannot open an upgraded database.
6. Open the new linked exchange or choose **Compare original & replay**. **Compare…** opens the
   comparison with the current request as A and, for a replay, its original as B; it also accepts any
   other capture ID. The
   diff compares complete UTF-8 JSON request bodies and keeps sensitive fields masked. Switch
   between **Side by side** and **Inline** using the comparison toolbar.

**Copy as curl** uses the redacted incoming request, even in the unredacted Raw tab. The command
targets the configured origin (or `http://127.0.0.1:4000` without a configured target). It
omits redacted headers and incomplete or unsupported bodies. It is a debugging example;
use **Replay request** for the stored bytes.

**Export…** offers **Copy as JSON**, **Download .json**, and **Download curl script**. The JSON is the
same redacted, size-limited view the inspector shows by default, even if the Raw tab is open. The
script is the **Copy as curl** command with a `#!/bin/sh` line, saved as `kera-<id>.sh`. Both are
generated in the browser from existing API responses; nothing is stored on disk by Kera.

## Local API

| Method and path                 | Parameters and response                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/requests`             | `search`, `status` (exact HTTP status, `1xx`–`5xx`, or `none`), `provider`, `path` (literal substring), `replays=true`, `limit` (1–1000, default 100), and the paging cursor `before_timestamp` with `before_id` (both or neither, taken from the last row of the previous page). Returns `{ requests, replayEnabled, total, flagged }`, newest first; `total` is the number of stored captures and `flagged` the number flagged for your agent. `search` checks metadata and a bounded redacted body preview.                                                                                                                               |
| `GET /api/requests/:id`         | Returns `{ ok: true, request }` with redacted, compressed details, including `failureHint` (`errorLine`, `possibleCausePaths` as JSON Pointers into the request body, and `reason`) for failed captures, or `null`. The hint is a heuristic derived from untrusted captured data. `?raw=true` requests the less compressed view, still subject to the startup redaction policy and byte limits.                                                                                                                                                                                                                                              |
| `GET /api/requests/:id/curl`    | Returns `{ ok: true, command, bodyOmitted }` with a shell-quoted, always-redacted curl example.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /api/requests/:id/replay` | Optional JSON: `{ "overrideBody": "<text>", "overrideHeaders": { "name": "value" } }`. Use `null` to remove the body and a string array for repeated header values. Returns the core replay result, including any signature warnings and the redacted `exchange` when available.                                                                                                                                                                                                                                                                                                                                                             |
| `GET /api/diff?id_a=…&id_b=…`   | Returns `added`, `removed`, and `changed` entries with JSON Pointer paths, plus a `truncated` flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/instances`            | Only when the dashboard runs inside a Kera process (`kera listen`, `kera ui`); otherwise 404. Returns `{ instances }`: the registered processes in this data directory, ordered by PID, in the same public view as `kera status` plus `current` (this dashboard's own process). It never includes the data directory or control keys.                                                                                                                                                                                                                                                                                                        |
| `POST /api/instances/:pid/stop` | Same availability. Requires `X-Kera-Confirm: stop` and `{ "confirm": true }`. Stops only a live registered process through its authenticated control channel and answers `{ ok: true, state: "stopped" }`, or `{ ok: true, state: "stopping", current: true }` for this process (the reply is sent before shutdown starts). Errors: `INSTANCE_NOT_FOUND` (404, no registered process answered its control channel for that PID, including one that is running but stalled), `STOP_TIMEOUT` (504, still shutting down after 3 s), `STOP_UNAVAILABLE` (502, the process answered the check but then refused the stop), 400 for an invalid PID. |
| `GET /api/tunnel`               | Only when the dashboard runs inside a Kera process; otherwise 404. Returns `{ available, state, url }` where `state` is `off`, `starting`, `on` or `failed`. `available` is true when this process, or else exactly one registered `kera listen`, offers tunnel control. Only a listener whose proxy is on `127.0.0.1` does.                                                                                                                                                                                                                                                                                                                 |
| `POST /api/tunnel`              | Same availability. Body `{ "enabled": true }` or `{ "enabled": false }`; turning it on also requires `X-Kera-Confirm: public`. Returns `{ ok: true }` once the owning process accepted the command; the tunnel then starts or stops in the background, so poll `GET /api/tunnel`. Errors: `TUNNEL_UNAVAILABLE` (404), `TUNNEL_CONTROL_FAILED` (502), `CONFIRMATION_REQUIRED` (400).                                                                                                                                                                                                                                                          |
| `DELETE /api/requests`          | Requires `X-Kera-Confirm: clear` and `{ "confirm": true }` in the JSON body. Returns `{ deletedCount }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/events`               | `text/event-stream`. `ready` includes `{ tunnelUrl, version, proxyAddress, targetUrl, dataDir, maxStoredRequests }`; `tunnel` publishes `{ url }` on a status change (`null` when unavailable). `traffic` sends `{ captures, replays }` summaries. Empty arrays invalidate the list after a store change such as deletion.                                                                                                                                                                                                                                                                                                                   |

Use a `Host` of `127.0.0.1` or `localhost` on the dashboard port. For mutations,
send the matching HTTP `Origin`, `X-Kera-UI: 1`, and `Content-Type: application/json`
for JSON bodies. Replay payloads are subject to the core byte limit; the encoded
JSON request is capped at 8 MiB + 64 KiB. The API returns structured errors with
an `error.code` and `error.message`. A completed replay with an upstream `4xx` or
`5xx` still records the response and returns `ok: true`; check `responseStatus`.

See [Dashboard security](SECURITY.md#local-dashboard) for origin checks and exposure.
