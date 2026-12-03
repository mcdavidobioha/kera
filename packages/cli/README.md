# Kera CLI

Kera captures HTTP traffic and webhooks, inspects redacted payloads, and replays requests against
your development app. It shares the same local SQLite database as `kera-mcp`.

Install the CLI, start your development app on port `3000`, and run Kera in a separate terminal:

```bash
npm install -g kera-terminal
kera listen 3000
```

If npm reports an `allowScripts` warning for `better-sqlite3`, see the
[npm install-script guidance](https://github.com/mcdavidobioha/kera/blob/main/docs/CLI.md#npm-install-script-warning).

Send a request to your app through `http://127.0.0.1:4000`. Then list captures in another
terminal and replace `<capture-id>` with an ID from the list:

```bash
kera requests --limit 5
kera inspect '<capture-id>' --json
```

Use `kera tui` to watch an existing listener from the terminal or `kera ui` to open
the traffic dashboard at `http://127.0.0.1:4040`. `kera listen 3000` runs the proxy and
dashboard together; add `--no-dashboard` to skip the dashboard or `--no-open` to keep it from
opening a browser tab. Use `kera restart` to restart running instances with their saved settings.

Use `kera mcp --target http://127.0.0.1:3000` to run the MCP `stdio` server from an MCP
client configuration.
It accepts the same MCP flags as `kera-mcp`, including `--tunnel`, `--data-dir`, and
`--max-requests`.

Use `kera status` to list active instances and `kera stop --port 4000` to stop a registered
instance gracefully. Run `kera update --check` to check npm without installing anything.

If the global `kera` name is already in use, run `npx --yes --package=kera-terminal -- kera`
with the same arguments. See the
[CLI guide](https://github.com/mcdavidobioha/kera/blob/main/docs/CLI.md) for more commands.

## Privacy & Data Handling

- **Local-first:** Kera requires no account or hosted service and collects no analytics
  or telemetry. The loopback dashboard serves bundled assets and uses system fonts.
- **Storage and deletion:** Captures live in `~/.kera/traffic.db` by default (`0600` on POSIX),
  with the newest 1,000 kept by default. The database can contain original headers and body
  bytes. Inspection redacts recognized secrets by default. Run `kera clear` and confirm to
  delete captures, or stop Kera and delete `~/.kera/` (or your configured data directory) to
  remove the store.
- **Network access:** A configured remote target receives forwarded and replayed requests.
  Cloudflare Quick Tunnels are off by default; `kera listen 3000 --tunnel` enables one, and
  proxied requests and responses transit Cloudflare. With `kera mcp`, your connected MCP
  client may send tool results to its model provider.

See the [security model](https://github.com/mcdavidobioha/kera/blob/main/docs/SECURITY.md),
[security policy](https://github.com/mcdavidobioha/kera/blob/main/SECURITY.md), and
[Privacy and Data Handling](https://github.com/mcdavidobioha/kera/wiki/Privacy-and-Data-Handling).
