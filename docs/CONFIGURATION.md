# Configuration Reference

The MCP entrypoint passes explicit startup flags to `loadConfig(options)`. Flags take
precedence over environment variables, then defaults. Use `--flag value` or `--flag=value`
for value-taking flags. Use `--tunnel` on its own to enable tunneling.
Run `kera-mcp --help` to list standalone MCP options without opening a listener or database.
See [MCP Client Setup](MCP_SETUP.md) for client JSON examples. The table covers MCP
startup; `--ui-port` is a terminal dashboard option.

| Flag               | Option              | Environment variable       | Default     | Accepted values                                                                       |
| ------------------ | ------------------- | -------------------------- | ----------- | ------------------------------------------------------------------------------------- |
| `--target`         | `targetUrl`         | `KERA_TARGET_URL`          | Required    | Absolute HTTP or HTTPS URL without credentials, e.g. `http://localhost:3000`.         |
| `--host`           | `listenHost`        | `KERA_LISTEN_HOST`         | `127.0.0.1` | Hostname or IP address. IPv6 literals may be bracketed.                               |
| `--port`           | `listenPort`        | `KERA_LISTEN_PORT`         | `4000`      | Integer from `1` to `65535`.                                                          |
| `--tunnel`         | `tunnel`            | `KERA_TUNNEL`              | `false`     | Boolean option, or `true` / `false` in the environment.                               |
| —                  | —                   | `KERA_CLOUDFLARED_PATH`    | Auto        | Path to an executable to use for tunneling. Relative paths use the working directory. |
| `--data-dir`       | `dataDir`           | `KERA_DATA_DIR`            | `~/.kera/`  | Nonempty directory path. `~/` expands to the user's home directory.                   |
| `--max-requests`   | `maxStoredRequests` | `KERA_MAX_STORED_REQUESTS` | `1000`      | Positive integer; all retained rows count, including failures.                        |
| `--max-body-bytes` | `maxBodyBytes`      | `KERA_MAX_BODY_BYTES`      | `1048576`   | Positive integer; the capture limit is per request or response body.                  |
| —                  | `redactionPolicy`   | `KERA_REDACTION_POLICY`    | `redact`    | `redact` or `allow-unredacted-raw`; compressed inspection always redacts.             |
| `--log-level`      | `logLevel`          | `KERA_LOG_LEVEL`           | `info`      | `error`, `warn`, `info`, or `debug`.                                                  |

For terminal commands other than `kera mcp`, see the [CLI guide](CLI.md).
`kera listen` takes a positional target and uses `--port` and `--host` as proxy overrides.
It requires `--tunnel` to start a tunnel, even if `KERA_TUNNEL=true` is set.
Set `KERA_DATA_DIR`, `KERA_MAX_STORED_REQUESTS`, and `KERA_MAX_BODY_BYTES` to change the
shared storage and capture limits from the terminal.
For inspection, `KERA_MAX_BODY_BYTES` also caps each decompressed body at the configured value
or 1 MiB, whichever is lower. This applies to `kera inspect` and standalone `kera ui` even
without a configured target. MCP can override the environment value with `--max-body-bytes`.

Numeric flag and environment values are parsed as decimal integers and must be within
JavaScript's safe integer range. `loadConfig` returns an absolute `dataDir` path; relative
directory paths are resolved from the process working directory.
An explicit target port must be in `1..65535`.

The MCP entrypoint applies the startup redaction policy to `KeraService`. If you use the library,
pass the loaded config to `new KeraService(repository, config)`. Inspection requests accept only
`raw`; they cannot change the policy.
See [Security](SECURITY.md#inspection-redaction) for the implications of allowing unredacted output.

Diagnostics go to stderr. `info` and `debug` also show the startup readiness line;
`warn` and `error` suppress it. Stdout carries only MCP JSON-RPC messages.

When enabled, a Cloudflare Quick Tunnel forwards public HTTPS to `http://127.0.0.1:<listenPort>`.
Kera rejects any other `listenHost` in tunnel mode. It looks for `cloudflared` in this order:

1. `KERA_CLOUDFLARED_PATH`, if set. A missing or non-executable override reports an error.
2. A system executable on `PATH`.
3. The binary location exposed by the included `cloudflared` npm wrapper. If no executable is
   present there, Kera reuses a cached copy in `KERA_DATA_DIR` or downloads a copy from
   Cloudflare's GitHub releases into that directory.

The first download requires internet access and may take up to 60 seconds. Kera then runs the
executable without the user's named-tunnel settings, waits up to 30 seconds for the first edge
connection, and routes both tunnel streams to stderr. Installer output stays off MCP stdout.
If setup fails, check stderr and `get_tunnel_url`; the MCP tools and local capture remain available.
Restore access to GitHub or point `KERA_CLOUDFLARED_PATH` to an existing executable, then restart.
Remove `--tunnel` and unset `KERA_TUNNEL` or set it to `false` to disable tunneling.
See [Public tunnels](SECURITY.md#public-tunnels).

On POSIX platforms, Kera creates the data directory with mode `0700`. An existing data directory
must already have `0700` permissions. `<dataDir>/traffic.db` and its SQLite sidecar files use
mode `0600`. Kera checks existing files on open and rejects symbolic links for the data directory,
database, or sidecars. POSIX permission modes are not applied on Windows.

The HTTP proxy uses the target URL's origin; incoming paths and raw queries are forwarded as
received. If the target port matches the listener, Kera checks for an address overlap using the target's
effective HTTP or HTTPS port and the resolved host addresses. `localhost`, IPv4 loopback, and
`::1` are treated as equivalent. If Kera cannot resolve a hostname needed for that check, startup
validation fails before creating the data directory.

The CLI dashboard uses `KERA_UI_PORT` (default `4040`, range `1..65535`). Override it
with `kera ui --port <port>` or `kera listen --ui-port <port>` (disable it with `kera listen --no-dashboard`). Its bind
address is always `127.0.0.1`. See [Dashboard](DASHBOARD.md).
