# Kera Architecture

## Workspace layout

The repository builds two public packages from four packages under `packages/`:

| Directory             | Package                    | Responsibility                                                                               |
| --------------------- | -------------------------- | -------------------------------------------------------------------------------------------- |
| `packages/core/`      | `@kera-internal/core`      | Shared startup validation, proxy, capture, SQLite, replay, redaction, providers, and tunnel. |
| `packages/mcp/`       | `kera-mcp`                 | MCP `stdio` tool schemas and results. Ships the `kera-mcp` executable and library exports.   |
| `packages/cli/`       | `kera-terminal`            | The owned `kera` binary: terminal commands, `kera mcp`, dashboard, and interactive feed.     |
| `packages/dashboard/` | `@kera-internal/dashboard` | Loopback HTTP API, live SSE feed, and static browser UI shipped inside `kera-terminal`.      |

## Core vs. Interface Adapter Separation

Kera is structured around a strict boundary between the core and its adapters:

1. **Core Engine:** Owns the proxy, SQLite and request lifecycle independently of either transport.
2. **Application Service (`packages/core/src/services/kera-service.ts`):** Exposes `listRequests`,
   `inspectRequest`, `replayRequest`, `diffPayloads`, `clearTraffic`, `getTunnelStatus`, and
   `getTrafficVersion`.
3. **Adapters:** Validate input, call core services, and format results. Both builds bundle the
   core into their own `dist/`; neither requires a private workspace package at runtime.
   `kera-terminal` also bundles the dashboard code and assets. Its `kera mcp` subcommand
   delegates to the declared public `kera-mcp` dependency, which npm installs automatically.

## MCP stdio lifecycle

Running `kera-mcp` (the package's `dist/index.js`) or `kera mcp` from the umbrella CLI starts
the MCP process. Importing `kera-mcp` keeps the library API side-effect free. Startup parses [flags and environment settings](CONFIGURATION.md),
opens SQLite, and starts the proxy before connecting the MCP SDK stdio transport. Stdout carries
one JSON-RPC message per line; startup and error diagnostics go to stderr.

The MCP and CLI entrypoints start the optional `CloudflaredTunnel` after the proxy binds.
The core provider resolves the executable and isolates any first-use download in a subprocess.
The provider waits for a validated Quick Tunnel URL and the first registered edge connection.
`get_tunnel_url` reads live provider status through `KeraService`, including during startup or
after an unexpected exit. The local proxy and MCP remain available if the tunnel fails.

MCP handlers validate tool inputs and return structured data plus a JSON text representation
for clients that read text results. List output is capped at 24 KiB of summaries and tool
data at 64 KiB before the adapter wraps it with both representations. Tool errors include a
code and message; unexpected failures receive a generic diagnostic. `clear_traffic` returns
the requested scope without deleting anything unless `confirm: true` is supplied.

On `SIGINT`, `SIGTERM`, or stdin closure, Kera stops the tunnel child and stops accepting MCP
calls and HTTP connections. It allows active tool calls to finish and gives active HTTP connections up to
five seconds to drain before closing SQLite. It then gives already queued stdout replies up to
one second to flush so an MCP client that has stopped reading cannot hold the process open.

## CLI lifecycle

`kera listen` validates the target with the shared config loader, opens the same SQLite
database, and starts the same proxy and optional tunnel as MCP. `kera tui` attaches to the
database without binding a listener. Both views refresh persisted summaries and restore terminal
mode on exit. Store-only commands do not require a target URL. Replays require an explicit
configured origin; the capture schema has no upstream target field and is unchanged.
See the [CLI guide](CLI.md) for command and output details.

## Runtime instance registry

After binding, `listen`, `ui`, and the MCP server register in `<dataDir>/instances/` (`0700`
directory, `0600` files on POSIX). Each file is written atomically and contains one instance's
PID, listen addresses, redacted target URL, startup time, and active tunnel URL when present.
Clean shutdown removes the entry after the listeners and database close. Readers prune entries
whose PID no longer exists.

The registry uses a per-instance capability and a loopback control listener to verify live
status and request shutdown. The registered process signals itself to enter the existing
graceful shutdown path; a PID in a stale or forged file is never used to send a termination
signal. The MCP transport schedules self-stop only after sending the requesting tool's reply.

A `kera listen` process also registers a `RuntimeTunnelControl` (`state`, `start`, `stop`) for its
idle `CloudflaredTunnel`. The control channel adds `POST /tunnel/on` and `POST /tunnel/off`; each
request's proof is bound to its own action, so a stop or status proof cannot start a tunnel. The
status reply carries the tunnel state, which the public instance view exposes as `tunnelState`.
The dashboard's `GET/POST /api/tunnel` find the one registered proxy that owns a tunnel and call
core `setRuntimeTunnel`, the same path for its own process and another one.

## Dashboard lifecycle

`kera listen` runs a separate loopback HTTP listener alongside the proxy (unless `--no-dashboard`) with
the same `KeraService`. `kera ui` opens its own connection to the shared SQLite store and
doesn't start a proxy. If given a target, dashboard replay settings exclude both the
dashboard address and the configured proxy listener. The proxy is the only listener that
can be tunneled. The CLI closes SSE connections and waits for in-flight replays before
closing SQLite.

The dashboard adapter validates HTTP inputs, serves bundled static assets, and calls
`KeraService` directly. While browser clients are connected, the shared repository notifies
the dashboard after it commits a capture or replay. One timer also checks the SQLite traffic
version every 250 ms. The version combines connection-local `total_changes()` with
`PRAGMA data_version` to detect other processes' commits and avoid duplicate updates.
The adapter sends new summaries, invalidations, and live tunnel URL changes through SSE.
The browser reloads the filtered list unless paused. The dashboard requests bounded
body search and curl export through core; both use redacted previews. When the CLI passes a
`runtime` option (`dataDir` and a `stopSelf` callback), the dashboard also serves
`GET /api/instances` and `POST /api/instances/<pid>/stop`, backed by core
`listRuntimeInstances` and `stopRuntimeInstances`, which reach only registered instances over
their authenticated loopback control channel. Stopping the dashboard's own process replies
first, then calls `stopSelf`. Without the option the routes answer 404 and the UI hides the
section. On reconnect,
the browser takes a fresh snapshot. See [Dashboard API](DASHBOARD.md#local-api).

## Reverse proxy and capture

```ts
import { loadConfig, openDatabase, RequestRepository, startProxyServer } from 'kera-mcp';

const config = await loadConfig({ targetUrl: 'http://127.0.0.1:3000' });
const database = openDatabase(config.dataDir);
const repository = new RequestRepository(database, config.maxStoredRequests);
const server = await startProxyServer(config, repository);
// At shutdown, close the server before closing the database.
```

1. Hono and `@hono/node-server` accept HTTP on `listenHost` and `listenPort`. Startup rejects a
   missing or invalid bind host or a target that points to the listener, and writes bind failures
   to stderr. A client request with any `x-kera-hop` header receives `508 Loop Detected` before
   Kera reads the body or sends `100 Continue`, with no forwarding or capture.
2. The proxy assigns a UUID and records the start time. It forwards the original method,
   origin-form path, and query (including escaping and separators) using Node's raw HTTP bindings.
   Only the configured target's HTTP or HTTPS origin is used. Upstream redirects are returned to
   the client without following them.
3. Both directions remove connection-specific headers, including every field named by any
   `Connection` header. Outbound requests get the upstream `Host`, `x-kera-hop: 1`, and fresh
   framing: a streamed request body uses chunked transfer encoding instead of the client's
   `Content-Length` or transfer framing. Kera handles `Expect: 100-continue` at the listener.
   The captured header maps use the original headers on each side, with lowercase keys and
   separate values for repeated headers such as `Set-Cookie`. Node's header byte limit still applies.
4. The proxy streams both bodies with backpressure. Capture retains up to `maxBodyBytes` per body
   while counting all observed bytes. A truncation flag means the capture limit was exceeded.
   Interrupted streams record the observed byte count and an error. When an upload did not
   finish, its diagnostic distinguishes that from an error after a complete upload.
   An empty capture stores a `NULL` body with size zero.
5. The upstream deadline defaults to 30 seconds; library callers can pass `upstreamTimeoutMs`
   as the third argument's option. Kera returns `502` for an upstream failure or `504` for a
   timeout before downstream response headers are sent. After sending headers it closes the
   interrupted response. The row stores upstream status and headers when available, along with
   the elapsed time and a safe error message; it does not store the generated gateway response
   as upstream traffic.
6. On response finish or disconnect, the capture service derives [provider metadata](PROVIDERS.md)
   from request headers and available body bytes, then inserts the row through `RequestRepository`.
   A SQLite write error is logged to stderr with the capture ID and does not change the HTTP response.

## Core services

```ts
import { KeraService } from 'kera-mcp';

const service = new KeraService(repository, config);
const [latest] = service.listRequests({ status: 500, limit: 1 });
const result = latest && service.inspectRequest(latest.id);
```

- `listRequests({ limit, status, provider, pathContains, search, flaggedFirst })` uses the SQLite summary projection
  without loading bodies or headers. The default limit is 100, with a valid range of 1–1000.
  `status: null` matches records without an upstream response, `pathContains` is a literal
  substring, `search` matches ID, method, path, provider, or event type (ASCII case-insensitive),
  and `hasError` reflects the presence of a recorded proxy error. Each item carries `flagged`,
  and `flaggedFirst: true` lists flagged captures before the rest (it cannot be combined with a
  `before` cursor, which pages in timestamp order).
- `setRequestFlag(id, flagged)` flags or unflags a capture for the agent and returns
  `{ ok: true, flagged }` or `{ ok: false, error: { code: 'REQUEST_NOT_FOUND' | 'OPERATION_FAILED', message } }`.
  Only the dashboard calls it; MCP tools never set flags.
- `inspectRequest(id, { raw })` returns `{ ok: true, request }` (including `flagged`) or
  `{ ok: false, error: { code: 'REQUEST_NOT_FOUND', message } }`.
- `clearTraffic({ olderThanMinutes })` returns `{ deletedCount }` for rows strictly older than
  the cutoff. Calling `clearTraffic()` deletes all rows. An adapter must handle any user
  confirmation before calling this method.
- Operational failures in inspection and deletion return `{ ok: false, error: { code: 'OPERATION_FAILED', message } }`
  with a safe message and a stderr diagnostic. Neither includes a filesystem path or stack trace.

Inspection decodes `gzip` (including `x-gzip`), `deflate`, and Brotli (`br`) before applying
redaction and reducing the preview. Decoding is limited to a single compression coding per body
and at most `min(maxBodyBytes, 1 MiB)` of output. Corrupt, incomplete, and oversized compressed
bodies are omitted. Headers and byte counts still describe the original capture.
The compressed view removes low-signal browser and
cache headers and connection framing headers, prioritizes diagnostic and webhook headers, and
extracts text and title from HTML responses using an inert parser. Markup, scripts, styles, and
comments are excluded from the HTML
summary. JSON previews keep at most 20 entries per array and 512 UTF-16 code units per string,
and limit nesting and total nodes. Large JSON previews can fall back to bounded JSON text.

`raw: true` skips noisy-header filtering, HTML summarization, and JSON structural compaction.
It returns UTF-8 body text and re-serializes parsed JSON when redaction is enabled. Opaque bodies are
represented by size and an omission reason by default, or a bounded base64 prefix when the
operator allows unredacted raw output. Known compressed bodies that fail decompression are always
omitted. Both modes adjust body display and metadata to bound the
entire serialized inspection to 24 KiB (compressed) or 64 KiB (raw); body previews have separate
4 KiB or 16 KiB budgets per side. At most 1 MiB of stored bytes per side is considered for text
or JSON processing. See [inspection redaction](SECURITY.md#inspection-redaction) for rules.

`request.truncations[]` identifies shortened fields and incomplete body previews with `truncated: true`,
`originalBytes`, and a `hint`. Body entries report the original byte count and `capturedBytes`.
Where applicable `originalChars` reports the longest clipped string's UTF-16 length, and
`originalItems` reports the longest clipped array or the number of headers before the budget was
applied. The existing `requestBodyTruncated` and `responseBodyTruncated` flags refer to capture
at the proxy. A larger raw preview cannot recover bytes the proxy did not store. Neither mode
changes the underlying row.

## Replay and payload diffs

`new KeraService(repository, config)` enables `await service.replayRequest(id, options)`.
Replay uses the original method, path, query and captured bytes. `overrideBody` accepts a
`Uint8Array`, a UTF-8 string, or `null` to remove the body. A truncated or interrupted
request body requires an override. `overrideHeaders` replaces values by case-insensitive name and accepts repeated
values. The engine strips connection-specific and stale framing headers, regenerates `Host`
and body length, and sets `x-kera-hop: 1` and `x-kera-replay-of: <id>`.

Each replay uses one fresh connection, a 30-second deadline covering address resolution and
the HTTP exchange, and a request/response byte cap of `min(maxBodyBytes, 8 MiB)`. The engine
never follows a redirect or retries a request. See [Replay destinations](SECURITY.md#replay-destinations)
for the address and redirect policy.

The engine stores a new capture with `replayedFromId` pointing to the original. It also
saves failed exchanges that reached the HTTP attempt, including partial responses, when
storage is available. A completed exchange returns `{ ok: true, id, responseStatus, durationMs }`
after the response is received and the row saved. `ok` describes the exchange: an upstream
`500` is still recorded and returned as `responseStatus: 500`. A failure returns
`{ ok: false, error }` with the replay ID and observed status when available. Inspect the new ID
to view the response under the usual redaction policy. If the upstream sends a complete response
before the upload finishes, Kera records that response and closes the unfinished upload.

Replay captures are classified from their effective headers and body. For an originally signed
webhook, an attempted replay with changed body bytes or a replacement for a truncated body
adds `warnings: [{ code: 'SIGNATURE_MAY_BE_INVALID', message }]` to the result.

`service.diffPayloads(idA, idB)` compares complete stored request bodies as UTF-8 JSON.
It returns `added`, `removed`, and `changed` entries with JSON Pointer paths. Arrays are
compared by index and object key order does not matter. Sensitive values and subtrees use
the centralized JSON mask, even when unredacted raw inspection is enabled. An empty,
incomplete, content-encoded, binary, or invalid JSON body returns a structured error identifying
side `a` or `b`. The diff accepts up to 1 MiB per input and limits nesting to 64 levels. Its result
contains at most 200 entries within a 48 KiB entry budget; `truncated: true` indicates that
some entries did not fit.

## SQLite persistence

Call `loadConfig()` to validate startup settings and prepare the data directory, `openDatabase()`
to open `<dataDir>/traffic.db`, and `new RequestRepository(database, config.maxStoredRequests)`
to access stored traffic. The caller owns the connection and closes it with `database.close()`.
See [Configuration](CONFIGURATION.md) for defaults, environment variables, and permissions.

SQLite uses WAL mode. Pending migrations acquire a write transaction and advance
`PRAGMA user_version` only when the schema changes commit. An up-to-date database needs no
migration write lock. Schema version 1 creates the `requests` table; version 2 adds `flagged`:

| SQLite type          | Columns                                                                                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TEXT PRIMARY KEY`   | `id`                                                                                                                                                        |
| `TEXT NOT NULL`      | `method`, `path`, `raw_query`, `request_headers_json`                                                                                                       |
| `TEXT` (nullable)    | `provider`, `event_type`, `response_headers_json`, `error_message`, `replayed_from_id`                                                                      |
| `INTEGER NOT NULL`   | `timestamp`, `request_body_size`, `request_body_truncated`, `response_body_size`, `response_body_truncated`, `flagged` (version 2, `0` or `1`, default `0`) |
| `INTEGER` (nullable) | `response_status`, `duration_ms`                                                                                                                            |
| `BLOB` (nullable)    | `request_body`, `response_body`                                                                                                                             |

`timestamp` is Unix epoch milliseconds; `duration_ms` is elapsed milliseconds when available.
Body sizes are original byte counts supplied by capture, and truncation flags are `0` or `1`.
When a BLOB is present, its length must equal the original size for an untruncated body or be
smaller for a truncated body. The repository stores supplied bytes as-is; the capture layer
enforces `maxBodyBytes`.
`replayed_from_id` is optional metadata, so it remains usable after retention removes the original.
`flagged` marks a capture the user set aside for the agent (`setFlagged(id, flagged)` returns
whether the row exists). It lives on the row, so every delete path removes it, and new captures
and replays start unflagged. An older Kera cannot open a version 2 database.

Indexes cover `timestamp`, `response_status`, `provider`, and `path`. `listSummaries()` projects
metadata without loading headers or body BLOBs, supports a limit (default `100`), status
(`null` for no response), provider, and literal path substring filters. `getById()` loads and
validates the full record. `deleteOlderThan(minutes)` accepts whole minutes and deletes records
strictly older than the cutoff; `deleteAll()` removes all rows. Both return the number removed.

Inserts and pruning commit together. Retention counts every persisted row, including completed
exchanges and failed attempts. The newest timestamps are retained, with later inserts winning
timestamp ties. `prune()` applies the limit to existing records and returns the number removed.

## Data Normalization Rules

- **Raw Payloads:** Captured bytes are stored verbatim as `Uint8Array` / `BLOB` in SQLite.
- **HTTP Headers:** Header names are normalized to lowercase on capture while preserving multi-value headers (such as `set-cookie`) as `Record<string, string | string[]>`.
