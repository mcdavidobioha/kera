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
the traffic dashboard at `http://127.0.0.1:4040`. Use `kera listen 3000 --dashboard`
to run the proxy and dashboard together.

Use `kera mcp --target 3000` to run the MCP `stdio` server from an MCP client configuration.
It accepts the same MCP flags as `kera-mcp`, including `--tunnel`, `--data-dir`, and
`--max-requests`.

If the global `kera` name is already in use, run `npx --yes --package=kera-terminal -- kera`
with the same arguments. See the
[CLI guide](https://github.com/mcdavidobioha/kera/blob/main/docs/CLI.md) for more commands.
