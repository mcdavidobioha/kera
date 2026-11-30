# Security Policy

## Supported Versions

Kera is currently in pre-release development (`0.1.x`). Security fixes are applied to the `main` branch.

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

If you discover a security vulnerability (such as SSRF bypasses in the replay engine, secret redaction leaks, path traversal, or unintentional network exposure), please report it privately to the project maintainers so it can be investigated and patched before public disclosure.

## Security Boundaries

- Kera is a **local development tool** designed to bind to `127.0.0.1` by default.
- Do not expose Kera directly to the public internet without explicit authentication and access controls.
- Captured traffic stored in `~/.kera/` may contain sensitive headers or payloads; protect local file permissions and clear traffic when no longer needed.
