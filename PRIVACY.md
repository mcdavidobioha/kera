# Privacy Policy

Last updated: 2026-12-04

Kera (`kera-mcp` and `kera-terminal`) is a local development tool. It runs on your machine, and the
project operates no servers that receive your data. This page explains what Kera stores, what can
leave your machine, and how to delete it.

## What Kera collects

Kera collects nothing about you. It has no user accounts, analytics, telemetry, or cloud sync, and
the Kera runtime sends no data to Kera or its maintainers. The local dashboard serves its own
assets and fonts, so it makes no external asset or CDN calls.

## What Kera stores on your machine

Kera records the HTTP traffic that passes through its local proxy. Each capture includes the
original headers and body bytes, which can include secrets such as tokens and webhook signatures.

- **Where:** `~/.kera/traffic.db` by default, or your configured data directory. On POSIX systems
  the directory uses mode `0700` and the database files use `0600`.
- **How much:** the newest 1,000 captures by default, including failures and replays.
- **Redaction:** inspection output is redacted by default. The stored capture is not. Redaction is
  name-based, so paths, free-form text, and unrecognized fields can still contain secrets.

## What can leave your machine

Kera does not send data to the project, but traffic can leave your machine in three ways you
control:

1. **Your AI client.** When an MCP client calls an inspection tool, Kera returns request and
   response excerpts to it over local `stdio`. The client may include them in the context it sends
   to your chosen model provider, or keep them in its own logs. Kera does not contact model
   providers directly. Treat captured content as sensitive before connecting a client.
2. **Your configured upstream.** Kera forwards and replays requests to the target you configure. A
   remote target receives that traffic, and redaction does not apply to forwarded or replayed
   requests.
3. **Public tunnels.** Off by default. If you enable one (`--tunnel`, or `KERA_TUNNEL=true` for the
   MCP server), public requests and responses pass through Cloudflare Quick Tunnels, and anyone
   with the randomly assigned URL can send traffic to your app. Cloudflare's own terms govern that
   transit.

## Deleting your data

- Run `kera clear` and confirm, or call the `clear_traffic` MCP tool with `confirm: true`.
- Delete one capture with the `delete_request` MCP tool.
- To remove everything, stop every Kera process and delete `~/.kera/` (or your configured data
  directory).

Deleting rows does not securely erase the underlying files, and it does not remove copies that were
already exported, backed up, or shared with other services, such as your AI client's logs.

## Children

Kera is a developer tool and is not directed at children.

## Changes and contact

Changes to this policy are made in this file and recorded in the repository history. For privacy
questions, open an issue at <https://github.com/mcdavidobioha/kera/issues>. For security
vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of filing a public issue.

See also the [security model](docs/SECURITY.md) and the
[Privacy and Data Handling wiki page](https://github.com/mcdavidobioha/kera/wiki/Privacy-and-Data-Handling).
