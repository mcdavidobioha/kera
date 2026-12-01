# Kera CLI

Kera captures HTTP traffic and webhooks, inspects redacted payloads, and replays requests against
your development app. It shares the same local SQLite database as `kera-mcp`.

Install the CLI, start your development app on port `3000`, and run Kera in a separate terminal:

```bash
npm install -g kera-terminal
kera listen 3000
```

Send a request to your app through `http://127.0.0.1:4000`. Then list captures in another
terminal and replace `<capture-id>` with an ID from the list:

```bash
kera requests --limit 5
kera inspect '<capture-id>' --json
```

Use `kera tui` to watch an existing listener. If the global `kera` name is already in use,
you can run `npx --yes --package=kera-terminal -- kera` with the same arguments. See the
[CLI guide](https://github.com/mcdavidobioha/kera/blob/main/docs/CLI.md) for more commands.
