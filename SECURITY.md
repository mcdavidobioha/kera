# Security Policy

## Supported Versions

Security fixes are developed on `main`. Use the latest published version of
[`kera-mcp`](https://www.npmjs.com/package/kera-mcp) or
[`kera-terminal`](https://www.npmjs.com/package/kera-terminal), as applicable.

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

If you discover a security vulnerability (such as SSRF bypasses in the replay engine, secret redaction leaks, path traversal, or unintentional network exposure), please report it privately to the project maintainers so it can be investigated and patched before public disclosure.

Include the affected package and version, the configuration needed to reproduce the issue,
and a minimal example using test data. Leave out credentials and real captured traffic.

## Security Boundaries

- Kera is a **local development tool**. The proxy binds to `127.0.0.1` by default, and public
  tunnels are off by default. Keep authentication and webhook signature verification enabled
  in your upstream app.
- The local capture database (`~/.kera/traffic.db` by default) may contain original secrets.
  Kera redacts inspection output by default; it does not redact the stored capture.
- Kera collects no telemetry or analytics. A connected MCP client may share tool output with
  its model provider, and traffic can leave your machine through a configured remote upstream
  or an enabled public tunnel.

See the [security model](docs/SECURITY.md) for technical controls and
[Privacy and Data Handling](https://github.com/mcdavidobioha/kera/wiki/Privacy-and-Data-Handling)
for retention, deletion, and third-party data handling.
