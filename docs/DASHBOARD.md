# Kera local dashboard

The dashboard server and browser assets ship inside `kera-terminal`. Install the package,
start your development app on port `3000`, then start the Kera proxy and dashboard:

```bash
npm install -g kera-terminal
kera listen 3000 --dashboard
```

Send traffic through the proxy at `http://127.0.0.1:4000` and open the dashboard at
**http://127.0.0.1:4040**. To browse existing traffic or watch another CLI or MCP
process, start just the dashboard:

```bash
kera ui
kera ui --port 4140 --target 3000
kera listen 3000 --dashboard --ui-port 4140
```

Both commands share `~/.kera/traffic.db` by default. Set the same `KERA_DATA_DIR`
in each process when using a different store. `KERA_UI_PORT` sets the dashboard
port for either command; the explicit flag wins (`--port` or `--ui-port` for
`kera ui`; `--ui-port` for `kera listen --dashboard`). The dashboard always binds
to `127.0.0.1`. In standalone mode, set `--target` or `KERA_TARGET_URL` to enable
replay; if a separate local proxy uses a custom port, set `KERA_LISTEN_PORT` to
that port so core replay excludes it.

Use `kera stop --port 4040` to stop a registered dashboard on the default port. If the
dashboard shares a `kera listen --dashboard` process, this also stops that process's proxy.

## Control the live feed

Captures and replays in the dashboard's own process appear as soon as they are saved.
The dashboard checks the shared SQLite store every 250 ms for writes from separate
`kera listen` or `kera-mcp` processes.

- Use **All**, **2xx**, **4xx**, **5xx**, or **Replays** and the provider dropdown.
  Webhook providers have inline brand marks in the list and inspector; generic HTTP uses a globe.
- Search by path, ID, method, provider, event type, or a substring in the redacted request body
  preview. Body search covers complete textual captures up to 64 KiB and searches the first
  16 KiB of the redacted preview.
- **Pause** holds the visible list and counts incoming captures and replays until **Resume**.
  **Auto-scroll** follows the newest capture; turn it off to keep your place while the feed updates.
- Switch among **Light**, **Dark**, and **System** in the header. The browser remembers your choice
  and swaps the Kera mark to match.
- When you run `kera listen --dashboard --tunnel`, the header displays the active public tunnel
  URL. Click it to copy. A standalone dashboard cannot see tunnels owned by other processes.

| Shortcut               | Action                                            |
| ---------------------- | ------------------------------------------------- |
| `/`, `⌘K`, or `Ctrl+K` | Focus search                                      |
| `j` / `↓`, `k` / `↑`   | Select the next or previous request               |
| `r`                    | Replay the selected request                       |
| `c`                    | Copy the selected request as curl                 |
| `Esc`                  | Close the active editor, comparison, or inspector |

## Debug an exchange

1. Select a row. **Payload** shows the incoming request body, and **Copy payload** copies
   that preview. **Response** shows the upstream status, headers, and body, with a
   separate **Copy response body** action.
2. Toggle **Raw view** for a larger bounded preview. It stays redacted unless
   `KERA_REDACTION_POLICY=allow-unredacted-raw` was configured at startup.
3. Use **Replay original** to send the stored bytes once, or **Edit & replay** to
   replace or remove the body and override selected headers. A body pasted from a
   preview may be redacted, abbreviated, or reformatted. Replaying invokes the
   upstream handler again. A truncated or interrupted upload requires an explicit body
   override. Changing a signed payload may invalidate its signature.
4. Open the new linked exchange or choose **Compare original & replay**. **Compare
   payloads** also accepts two arbitrary capture IDs. The diff compares complete
   UTF-8 JSON request bodies and keeps sensitive fields masked. Switch between
   **Side by side** and **Inline** using the comparison toolbar.

**Copy as curl** uses the redacted incoming request, even in unredacted Raw view. The command
targets the configured origin (or `http://127.0.0.1:4000` without a configured target). It
omits redacted headers and incomplete or unsupported bodies. It is a debugging example;
use **Replay original** for the stored bytes.

**Clear traffic** prompts before deleting all captures from the shared database.

## Local API

| Method and path                 | Parameters and response                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/requests`             | `search`, `status` (exact HTTP status, `1xx`–`5xx`, or `none`), `provider`, `path` (literal substring), `replays=true`, `limit` (1–1000, default 100), and the paging cursor `before_timestamp` with `before_id` (both or neither, taken from the last row of the previous page). Returns `{ requests, replayEnabled, total }`, newest first; `total` is the number of stored captures. `search` checks metadata and a bounded redacted body preview. |
| `GET /api/requests/:id`         | Returns `{ ok: true, request }` with redacted, compressed details, including `failureHint` (`errorLine`, `possibleCausePaths` as JSON Pointers into the request body, and `reason`) for failed captures, or `null`. The hint is a heuristic derived from untrusted captured data. `?raw=true` requests the less compressed view, still subject to the startup redaction policy and byte limits.                                                       |
| `GET /api/requests/:id/curl`    | Returns `{ ok: true, command, bodyOmitted }` with a shell-quoted, always-redacted curl example.                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/requests/:id/replay` | Optional JSON: `{ "overrideBody": "<text>", "overrideHeaders": { "name": "value" } }`. Use `null` to remove the body and a string array for repeated header values. Returns the core replay result, including any signature warnings and the redacted `exchange` when available.                                                                                                                                                                      |
| `GET /api/diff?id_a=…&id_b=…`   | Returns `added`, `removed`, and `changed` entries with JSON Pointer paths, plus a `truncated` flag.                                                                                                                                                                                                                                                                                                                                                   |
| `DELETE /api/requests`          | Requires `X-Kera-Confirm: clear` and `{ "confirm": true }` in the JSON body. Returns `{ deletedCount }`.                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/events`               | `text/event-stream`. `ready` includes `{ tunnelUrl }`; `tunnel` publishes `{ url }` on a status change (`null` when unavailable). `traffic` sends `{ captures, replays }` summaries. Empty arrays invalidate the list after a store change such as deletion.                                                                                                                                                                                          |

Use a `Host` of `127.0.0.1` or `localhost` on the dashboard port. For mutations,
send the matching HTTP `Origin`, `X-Kera-UI: 1`, and `Content-Type: application/json`
for JSON bodies. Replay payloads are subject to the core byte limit; the encoded
JSON request is capped at 8 MiB + 64 KiB. The API returns structured errors with
an `error.code` and `error.message`. A completed replay with an upstream `4xx` or
`5xx` still records the response and returns `ok: true`; check `responseStatus`.

See [Dashboard security](SECURITY.md#local-dashboard) for origin checks and exposure.
