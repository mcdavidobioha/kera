# Kera local dashboard

Start your development app, then start the Kera proxy and its dashboard:

```bash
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

## Debug an exchange

1. Filter the live stream by status, provider, path, or search for an ID, method, path,
   provider, or event type. Select a row to view request and response headers, query
   parameters, payload previews, and timing.
2. Toggle **Raw view** for a larger bounded preview. It stays redacted unless
   `KERA_REDACTION_POLICY=allow-unredacted-raw` was configured at startup.
3. Use **Replay original** to send the stored bytes once, or **Edit & replay** to
   replace or remove the body and override selected headers. A body pasted from a
   preview may be redacted, abbreviated, or reformatted. Replaying invokes the
   upstream handler again; changing a signed payload may invalidate its signature.
4. Open the new linked exchange or choose **Compare original & replay**. **Compare
   payloads** also accepts two arbitrary capture IDs. The diff compares complete
   UTF-8 JSON request bodies and keeps sensitive fields masked.

**Clear traffic** prompts before deleting all captures from the shared database.

## Local API

| Method and path                 | Parameters and response                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/requests`             | `search`, `status` (exact HTTP status, `1xx`–`5xx`, or `none`), `provider`, `path` (literal substring), and `limit` (1–1000, default 100). Returns `{ requests, replayEnabled }`, newest first. Search matches ID, method, path, provider, or event type (ASCII case-insensitive).                                        |
| `GET /api/requests/:id`         | Returns `{ ok: true, request }` with redacted, compressed details. `?raw=true` requests the less compressed view, still subject to the startup redaction policy and byte limits.                                                                                                                                          |
| `POST /api/requests/:id/replay` | Optional JSON: `{ "overrideBody": "<text>", "overrideHeaders": { "name": "value" } }`. Use `null` to remove the body and a string array for repeated header values. Returns the core replay result, including any signature warnings and the redacted `exchange` when available.                                          |
| `GET /api/diff?id_a=…&id_b=…`   | Returns `added`, `removed`, and `changed` entries with JSON Pointer paths, plus a `truncated` flag.                                                                                                                                                                                                                       |
| `DELETE /api/requests`          | Requires `X-Kera-Confirm: clear` and `{ "confirm": true }` in the JSON body. Returns `{ deletedCount }`.                                                                                                                                                                                                                  |
| `GET /api/events`               | `text/event-stream`. A `ready` event signals the client to load its list. `traffic` events carry `{ captures, replays }` with newly observed summaries from the latest 1,000 retained rows. Empty arrays signal a store change without newly visible rows, such as a deletion. Reconnect and reload the list to catch up. |

Use a `Host` of `127.0.0.1` or `localhost` on the dashboard port. For mutations,
send the matching HTTP `Origin`, `X-Kera-UI: 1`, and `Content-Type: application/json`
for JSON bodies. Replay payloads are subject to the core byte limit; the encoded
JSON request is capped at 8 MiB + 64 KiB. The API returns structured errors with
an `error.code` and `error.message`. A completed replay with an upstream `4xx` or
`5xx` still records the response and returns `ok: true`; check `responseStatus`.

See [Dashboard security](SECURITY.md#local-dashboard) for origin checks and exposure.
