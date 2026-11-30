# Kera Architecture

## Core vs. Interface Adapter Separation

Kera is structured around a strict boundary between **core domain services** (`src/core/`) and **interface adapters** (`src/mcp/`, and future CLI/Dashboard adapters):

1. **Core Engine (`src/core/`):** Owns HTTP proxying, raw request/response capture, SQLite persistence, replay execution, destination/loop guards, redaction, compression, and webhook provider detection. It has zero knowledge of MCP transport or CLI formatting.
2. **Application Service Layer (`src/core/services/kera-service.ts`):** Exposes clean, typed operations (`listRequests`, `inspectRequest`, `replayRequest`, `diffPayloads`, `clearTraffic`) consumed by any adapter.
3. **MCP Adapter (`src/mcp/`):** Validates incoming tool arguments with Zod, delegates execution to `KeraService`, and formats structured responses over `stdio`.

## Data Normalization Rules

- **Raw Payloads:** Stored verbatim as `Uint8Array` / `BLOB` in SQLite before any JSON parsing or compression occurs.
- **HTTP Headers:** Header names are normalized to lowercase on capture while preserving multi-value headers (such as `set-cookie`) as `Record<string, string | string[]>`.
- **Loop Detection:** Incoming requests containing `x-kera-hop` are rejected immediately with `508 Loop Detected`, and startup configuration rejects targets matching Kera's own bind address/port.

_(Detailed module diagrams and dependency notes will be updated as Milestones 1–5 are implemented.)_
