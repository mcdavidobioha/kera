# Configuration Reference

`loadConfig(options)` validates startup options with Zod. Defined explicit options take precedence
over environment variables, then defaults. No command-line argument parsing is implemented yet.

| Option              | Environment variable       | Default     | Accepted values                                                               |
| ------------------- | -------------------------- | ----------- | ----------------------------------------------------------------------------- |
| `targetUrl`         | `KERA_TARGET_URL`          | Required    | Absolute HTTP or HTTPS URL without credentials, e.g. `http://localhost:3000`. |
| `listenHost`        | `KERA_LISTEN_HOST`         | `127.0.0.1` | Hostname or IP address. IPv6 literals may be bracketed.                       |
| `listenPort`        | `KERA_LISTEN_PORT`         | `4000`      | Integer from `1` to `65535`.                                                  |
| `dataDir`           | `KERA_DATA_DIR`            | `~/.kera/`  | Nonempty directory path. `~/` expands to the user's home directory.           |
| `maxStoredRequests` | `KERA_MAX_STORED_REQUESTS` | `1000`      | Positive integer; all retained rows count, including failures.                |
| `maxBodyBytes`      | `KERA_MAX_BODY_BYTES`      | `1048576`   | Positive integer; the capture limit is per request or response body.          |
| `redactionPolicy`   | `KERA_REDACTION_POLICY`    | `redact`    | `redact` or `allow-unredacted-raw`; compressed inspection always redacts.     |
| `logLevel`          | `KERA_LOG_LEVEL`           | `info`      | `error`, `warn`, `info`, or `debug`; diagnostics use `stderr`.                |

Numeric environment values are parsed as decimal integers. `loadConfig` returns an absolute
`dataDir` path; other relative directory paths are resolved from the process working directory.
An explicit target port must be in `1..65535`.

Pass the loaded config to `new KeraService(repository, config)` to apply the startup
redaction policy. Inspection requests accept only `raw`; they cannot change the policy.
See [Security](SECURITY.md#inspection-redaction) for the implications of allowing unredacted output.

On POSIX platforms, Kera creates the data directory with mode `0700`. An existing data directory
must already have `0700` permissions. `<dataDir>/traffic.db` and its SQLite sidecar files use
mode `0600`. Kera checks existing files on open and rejects symbolic links for the data directory,
database, or sidecars. POSIX permission modes are not applied on Windows.

The HTTP proxy uses the target URL's origin; incoming paths and raw queries are forwarded as
received. If the target port matches the listener, Kera checks for an address overlap using the target's
effective HTTP or HTTPS port and the resolved host addresses. `localhost`, IPv4 loopback, and
`::1` are treated as equivalent. If Kera cannot resolve a hostname needed for that check, startup
validation fails before creating the data directory.
