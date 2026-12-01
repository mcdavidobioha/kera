---
'kera-mcp': patch
'kera-terminal': patch
---

Decode gzip (`gzip` and `x-gzip`), deflate, and Brotli HTTP bodies for MCP, CLI, and dashboard inspection. Decompression is bounded before secret redaction, and the original captured bytes stay intact.
