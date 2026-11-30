# Kera Architecture

## Phase 1 layout

Phase 1 ships as the single `@kera/mcp` package. Milestone 0 reserves these directories; later
Milestones 1–6 implement their modules:

| Directory     | Responsibility                                                                |
| ------------- | ----------------------------------------------------------------------------- |
| `src/config/` | Parse and validate startup settings, including the data directory and target. |
| `src/core/`   | Shared proxy, capture, SQLite, replay, redaction, and provider logic.         |
| `src/mcp/`    | MCP `stdio` adapter: validate tool arguments and format service results.      |

## Core vs. Interface Adapter Separation

Kera is structured around a strict boundary between **core domain services** (`src/core/`) and **interface adapters** (`src/mcp/`, and future CLI/Dashboard adapters):

1. **Core Engine (`src/core/`):** Owns HTTP proxying, raw request/response capture, SQLite persistence, replay execution, destination/loop guards, redaction, compression, and webhook provider detection. It has zero knowledge of MCP transport or CLI formatting.
2. **Application Service Layer (`src/core/services/kera-service.ts`):** Exposes clean, typed operations (`listRequests`, `inspectRequest`, `replayRequest`, `diffPayloads`, `clearTraffic`) consumed by any adapter.
3. **MCP Adapter (`src/mcp/`):** Validates incoming tool arguments with Zod, delegates execution to `KeraService`, and formats structured responses over `stdio`.

## Future workspaces

The root `pnpm-workspace.yaml` includes `.` and `packages/*`. Phase 2 will move the existing core
and MCP modules into their own workspaces and add the CLI. Phase 3 will add the dashboard workspace.

| Phase | Module           | Workspace             |
| ----- | ---------------- | --------------------- |
| 2     | `src/core/`      | `packages/core/`      |
| 2     | `src/mcp/`       | `packages/mcp/`       |
| 2     | `src/cli/`       | `packages/cli/`       |
| 3     | `src/dashboard/` | `packages/dashboard/` |

The CLI and dashboard paths in the module column are conceptual. Their adapters will be created
in their workspaces when those phases start.

## Reverse proxy and capture

```ts
import { loadConfig, openDatabase, RequestRepository, startProxyServer } from '@kera/mcp';

const config = await loadConfig({ targetUrl: 'http://127.0.0.1:3000' });
const database = openDatabase(config.dataDir);
const repository = new RequestRepository(database, config.maxStoredRequests);
const server = await startProxyServer(config, repository);
// At shutdown, close the server before closing the database.
```

1. Hono and `@hono/node-server` accept HTTP on `listenHost` and `listenPort`. Startup rejects a
   target that points to the listener and writes bind failures to stderr. A client request with
   any `x-kera-hop` header receives `508 Loop Detected` without forwarding or capture.
2. The proxy assigns a UUID and records the start time. It forwards the original method,
   origin-form path, and query (including escaping and separators) using Node's raw HTTP bindings.
   Only the configured target's HTTP or HTTPS origin is used. Upstream redirects are returned to
   the client without following them.
3. Both directions remove connection-specific headers, including every field named by any
   `Connection` header. Outbound requests get the upstream `Host`, `x-kera-hop: 1`, and fresh
   framing: a streamed request body uses chunked transfer encoding instead of the client's
   `Content-Length` or transfer framing. Node handles `Expect: 100-continue` at the listener.
   The captured header maps use the original headers on each side, with lowercase keys and
   separate values for repeated headers such as `Set-Cookie`.
4. The proxy streams both bodies with backpressure. Capture retains up to `maxBodyBytes` per body
   while counting all observed bytes. A truncation flag means the capture limit was exceeded.
   Interrupted streams also record an error and the number of bytes received before interruption.
   An empty capture stores a `NULL` body with size zero.
5. The upstream deadline defaults to 30 seconds; library callers can pass `upstreamTimeoutMs`
   as the third argument's option. Kera returns `502` for an upstream failure or `504` for a
   timeout before downstream response headers are sent. After sending headers it closes the
   interrupted response. The row stores upstream status and headers when available, along with
   the elapsed time and a safe error message; it does not store the generated gateway response
   as upstream traffic.
6. On response finish or disconnect, the capture service inserts the row through
   `RequestRepository`. A SQLite write error is logged to stderr with the capture ID and does
   not change the HTTP response.

## SQLite persistence

Call `loadConfig()` to validate startup settings and prepare the data directory, `openDatabase()`
to open `<dataDir>/traffic.db`, and `new RequestRepository(database, config.maxStoredRequests)`
to access stored traffic. The caller owns the connection and closes it with `database.close()`.
See [Configuration](CONFIGURATION.md) for defaults, environment variables, and permissions.

SQLite uses WAL mode. Pending migrations acquire a write transaction and advance
`PRAGMA user_version` only when the schema changes commit. An up-to-date database needs no
migration write lock. Schema version 1 creates the `requests` table:

| SQLite type          | Columns                                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `TEXT PRIMARY KEY`   | `id`                                                                                                        |
| `TEXT NOT NULL`      | `method`, `path`, `raw_query`, `request_headers_json`                                                       |
| `TEXT` (nullable)    | `provider`, `event_type`, `response_headers_json`, `error_message`, `replayed_from_id`                      |
| `INTEGER NOT NULL`   | `timestamp`, `request_body_size`, `request_body_truncated`, `response_body_size`, `response_body_truncated` |
| `INTEGER` (nullable) | `response_status`, `duration_ms`                                                                            |
| `BLOB` (nullable)    | `request_body`, `response_body`                                                                             |

`timestamp` is Unix epoch milliseconds; `duration_ms` is elapsed milliseconds when available.
Body sizes are original byte counts supplied by capture, and truncation flags are `0` or `1`.
When a BLOB is present, its length must equal the original size for an untruncated body or be
smaller for a truncated body. The repository stores supplied bytes as-is; the capture layer
enforces `maxBodyBytes`.
`replayed_from_id` is optional metadata, so it remains usable after retention removes the original.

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
