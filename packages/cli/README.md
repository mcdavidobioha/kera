# Kera CLI

Kera captures HTTP traffic and webhooks, inspects redacted payloads, and replays requests against
your development app. It shares the same local SQLite database as `kera-mcp`.

```bash
npx -y kera-cli listen 3000
npx -y kera-cli requests --status 5xx
```

Run `npx -y kera-cli --help` or see the [CLI guide](https://github.com/mcdavidobioha/kera/blob/main/docs/CLI.md).
