# Kera CLI

Kera captures HTTP traffic and webhooks, inspects redacted payloads, and replays requests against
your development app. It shares the same local SQLite database as `kera-mcp`.

Start your development app on port `3000`, then run `npx -y kera-cli listen 3000` in a separate
terminal. Send a request through the proxy and copy its ID from the list:

```bash
curl -i http://127.0.0.1:4000/health
npx -y kera-cli requests --limit 5
npx -y kera-cli inspect '<capture-id>' --json
```

Replace `/health` with a route your app handles. Use `npx -y kera-cli tui` to watch an existing
listener from another terminal.

Run `npx -y kera-cli --help` or see the [CLI guide](https://github.com/mcdavidobioha/kera/blob/main/docs/CLI.md).
