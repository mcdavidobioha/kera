# Kera Security Model

## Threat Model & Guardrails

1. **Network Exposure:** Kera binds to `127.0.0.1` by default. Public HTTPS forwarding is off unless the operator opts in.
2. **SSRF & Redirect Protection:** Replay is restricted to the configured target origin. Replays
   never follow redirects, and timeouts and size caps bound resource use.
3. **Forwarding Loop Prevention:** Startup validates that the target URL does not resolve to Kera's own listener, and `x-kera-hop` headers prevent recursive proxy loops.
4. **Secret Redaction:** The application service applies the same redaction rules to request and
   response inspection output. Captured data is untrusted, including text found in error pages.
5. **Local Data Sensitivity:** SQLite retains the original headers and captured body bytes.
   Inspection does not change the stored data.

## Local data and disclosure

Kera has no hosted capture store, cloud sync, analytics, or telemetry. By default, captures
are stored in `~/.kera/traffic.db`. On POSIX, the directory uses mode `0700` and the database
and its SQLite sidecars use `0600`. Kera keeps the newest 1,000 captures by default, including
failures and replays. See [Configuration](CONFIGURATION.md) for storage settings.

To delete captures, run `kera clear` and confirm or call `clear_traffic` with `confirm: true`.
These actions delete SQLite rows and do not securely erase the underlying files. To remove
the database and its sidecars, stop every Kera process using the store and delete `~/.kera/`
or your configured data directory. Local deletion does not remove copies already exported,
backed up, or shared with other services.

Kera returns MCP tool results over local `stdio`. Your client may send results to its model
provider or retain them in logs. Kera does not contact model providers directly. Inspection
redaction does not apply to forwarded or replayed traffic, which can leave your machine if
you configure a remote target. See
[Privacy and Data Handling](https://github.com/mcdavidobioha/kera/wiki/Privacy-and-Data-Handling)
for responsible use and third-party data handling.

## Public tunnels

`--tunnel` starts a Cloudflare Quick Tunnel. The MCP server also accepts `KERA_TUNNEL=true`;
the standalone CLI requires the explicit flag. Kera still binds to
`127.0.0.1`, but Cloudflare terminates public HTTPS and forwards HTTP traffic to that
listener through `cloudflared`. Requests and responses transit Cloudflare. The randomly
assigned URL is public and carries no authentication. Anyone who can reach it can send
requests to **every route** served by the configured upstream through Kera.

Use a development target with test data. Keep application authentication and webhook
signature verification enabled in your upstream app. Avoid exposing administrative routes,
debug endpoints, or real credentials. MCP redaction protects inspection output; it does not
sanitize proxied traffic, `cloudflared` logs beyond recognized URL credentials, or the SQLite
store. The tunnel exposes the HTTP proxy only; MCP remains on `stdio`. Stop the Kera process
running the tunnel when finished, and remove the temporary URL from webhook provider settings.

## Local dashboard

The dashboard binds only to `127.0.0.1` and is served separately from the application proxy.
`--host` and `--tunnel` apply to the proxy only. The dashboard has no account or login;
local processes able to connect to the port can access it.

- Every route checks `Host` against `127.0.0.1` or `localhost` on the actual dashboard port.
  A supplied `Origin` must match the HTTP origin for that exact host and port. Mutations also
  require an explicit matching `Origin` and `X-Kera-UI: 1`. The server grants no CORS access.
- Clearing stored traffic requires `X-Kera-Confirm: clear` and a JSON body with
  `"confirm": true`. The browser prompts before sending the request.
- Captured data is rendered as text. Responses are marked `no-store` and same-origin, and
  the dashboard's Content Security Policy blocks framing, inline code, and external resources.
  The dashboard serves its bundled assets and fonts locally.
- The inspector reuses the core redaction policy. Raw previews can expose secrets only when
  `KERA_REDACTION_POLICY=allow-unredacted-raw` is set. Stream events contain the same metadata
  as list results; they omit bodies, headers, and query strings.
- Body search and curl export always use core-redacted previews, including when unredacted raw
  inspection is enabled. The tunnel status event contains only the active public URL.
- Replay overrides apply only to the body and headers; the core checks the configured
  destination at the time of replay against both the proxy and dashboard sockets. See
  [Replay destinations](#replay-destinations).

### Flagging captures for your agent

Flagging lets the person at the dashboard mark a capture for the coding agent.

- The flag is one boolean per capture. Only the local user sets it, through the dashboard.
  Captured data cannot set it, and MCP tools can read it but never set or clear it.
- The only new mutating route is `POST /api/requests/<id>/flag` with the body
  `{"flagged": true}` or `{"flagged": false}`. The body is strictly validated (extra keys are
  rejected) and capped at 1 KiB. The route passes the same `Host`, `Origin` and `X-Kera-UI: 1`
  checks as every mutation. It needs no confirmation header because it is reversible and
  deletes nothing.
- `list_requests` and `inspect_request` expose only the boolean `flagged`. No captured text
  enters the flag, so it adds no prompt-injection channel; captured content stays untrusted.
- `list_requests` returns flagged captures first. That changes the order an agent sees, not
  what it can see; redaction is unchanged.
- The flag is a column on the capture row, so `clear_traffic`, `kera clear`, age cleanup and
  retention pruning remove it with the capture. A replay of a flagged capture is a new,
  unflagged capture.
- The change adds a database migration (`user_version` 2). Older Kera versions refuse to open
  such a database with "requires a newer version of Kera", so update `kera-mcp` and
  `kera-terminal` together.

### Stopping Kera processes from the dashboard

- The Session panel lists only instances registered in the dashboard's own data directory, with
  the same public view as `kera status` and `get_status`: PID, mode, local proxy and dashboard
  URLs, the redacted target and the public tunnel URL. It never shows the data directory path
  or control keys.
- `POST /api/instances/<pid>/stop` needs the usual `Host`, `Origin` and `X-Kera-UI: 1` checks,
  plus `X-Kera-Confirm: stop` and the JSON body `{"confirm": true}` (strict, 1 KiB cap). The
  browser asks for confirmation first. A cross-site page cannot send these headers because the
  server grants no CORS.
- Kera stops a process only through the registry's authenticated loopback control channel,
  exactly like `kera stop`: it never sends a signal to a PID, and a stale or forged entry is
  ignored. A PID that is not a live entry gets 404.
- Stopping the process that serves the dashboard sends the reply first, then runs that
  process's normal graceful shutdown (proxy, tunnel, dashboard, database).
- Stopping an MCP server ends the editor's Kera tools until the editor restarts it; the
  confirmation says so.
- Anyone who can reach the loopback dashboard port could already run `kera stop` as the same
  user, so this adds no new privilege; it adds a browser path to it, guarded as above.

### Public URL switch

- `POST /api/tunnel` with `{"enabled": true}` starts a Cloudflare Quick Tunnel to the proxy. It
  needs the usual `Host`, `Origin` and `X-Kera-UI: 1` checks plus `X-Kera-Confirm: public`; the
  browser asks first. `{"enabled": false}` needs no confirmation because it only reduces
  exposure. Bodies are strict and capped at 1 KiB.
- The dashboard reaches the tunnel's owner only through the registry's authenticated loopback
  control channel. Each command's proof is bound to its own action, so a captured stop or status
  proof cannot start a tunnel. Nothing is sent to a PID.
- A standalone dashboard controls a tunnel only when exactly one `kera listen` with a proxy is
  registered; otherwise the switch is hidden.
- Only a proxy on `127.0.0.1` can be tunneled; the tunnel's origin is always Kera's loopback
  listener.
- While the tunnel is on, anyone with the link can call every route of the app; the confirmation
  and a persistent warning bar say so. Cloudflared output never reaches the browser; failures
  show fixed text.
- Anyone able to reach the loopback dashboard port could already start a tunnel with
  `kera listen --tunnel`; this adds a guarded browser path.

## Local process control

`kera status`, `kera stop`, and the MCP process tools are scoped to the current Kera data
directory. The registry stores private per-instance credentials that are never included in
status or tool output. Stop requests authenticate to a loopback control listener and cannot
send termination signals to arbitrary numeric PIDs. `stop_server` requires confirmation and
excludes its own MCP session unless explicitly included. The dashboard can stop instances
through the same channel; see
[Stopping Kera processes from the dashboard](#stopping-kera-processes-from-the-dashboard)
and [Public URL switch](#public-url-switch).

## Inspection redaction

| Surface                               | Masked values                                                                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP headers                          | `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-shopify-hmac-sha256`, `verif-hash`, and names containing `token`, `secret`, `key`, `password`, or `signature`. Header names stay identifiable and lowercase; repeated values stay separate. |
| Query and URL-encoded form parameters | The credential fields listed below. Kera matches decoded names and retains the original spelling, order, and unrelated parameters.                                                                                                                             |
| JSON bodies                           | The credential fields listed below at any depth, including within arrays. The entire matching value is replaced.                                                                                                                                               |

Credential fields include `password`, `passwd`, `secret`, `token`, `access_token`,
`refresh_token`, `api_key`, `apikey`, `private_key`, `client_secret`, `authorization`,
`proxy-authorization`, `cookie`, `set-cookie`, `sig`, and `signature`.

Names are matched case-insensitively; query, form, and JSON matching also ignores hyphens and
underscores. Matching values are replaced with `[REDACTED]` (percent-encoded in query and form
strings). Declared JSON and bodies that look like JSON objects or arrays are withheld if they
cannot be safely parsed, including when capture cuts them short. Inspection decodes `gzip`,
`x-gzip`, `deflate`, and `br` within the configured limit before applying the same redaction.
Failed decompression withholds the body even in raw mode. Binary, unsupported encodings, and
non-UTF-8 bodies are summarized by metadata under the default policy. Redaction is name-based:
secrets placed in paths, arbitrary header values, or unstructured text and HTML are not detected.

`raw: true` preserves header and body detail up to the byte caps in
[Architecture](ARCHITECTURE.md#core-services). It still masks values unless the operator
explicitly sets `redactionPolicy: 'allow-unredacted-raw'` or
`KERA_REDACTION_POLICY=allow-unredacted-raw` at startup. That option can expose live secrets to
callers who request raw inspection. Compressed output always redacts, and inspection callers
cannot override the startup policy.

## Replay destinations

Replay uses only the configured `targetUrl` origin over HTTP or HTTPS. Callers may override
body bytes or headers, but cannot override the protocol, host, or port. Kera regenerates
authority and framing headers and rejects a destination that overlaps its listener.

- A normal hostname must resolve only to eligible public addresses. Setting the target to
  `localhost` explicitly allows loopback answers; setting it to a specific loopback or
  private IP literal allows that address. Other domain names cannot resolve into those
  ranges. For `localhost` with both families, Kera prefers IPv4; use `http://[::1]:PORT`
  for an IPv6-only listener.
- Link-local, multicast, unspecified, and known metadata addresses are blocked even when
  explicitly configured. IPv4-mapped IPv6 addresses are evaluated as IPv4.
- Kera validates DNS answers for each replay, pins one approved address for the connection,
  and checks the socket peer's address and port before sending the HTTP request. HTTPS still
  verifies the TLS certificate against the configured host.
- Redirects are never followed. Same-origin redirects are recorded as upstream responses;
  an empty, malformed, ambiguous, or cross-origin `Location` on `301`, `302`, `303`, `307`, or `308`
  returns `UNSAFE_REDIRECT`. Redirects to metadata addresses are rejected without probing them.

Replay can invoke the upstream handler again. A timeout or upstream error does not mean the
handler had no side effects. Kera sends each replay once and never automatically retries.
Payload diffs always redact sensitive JSON fields, regardless of the inspection policy.
Interrupted uploads require an explicit replay body override, even if every observed byte
fit within the capture limit.
