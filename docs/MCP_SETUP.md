# MCP Client Setup Guide

Kera runs as a local MCP `stdio` process on Node.js 20 or newer. Start your application
(for example, at `http://127.0.0.1:3000`), then point your MCP client at either production
entrypoint:

- **Zero-install MCP package:** `npx -y kera-mcp --target http://127.0.0.1:3000`
- **Global umbrella CLI:** `npm install -g kera-terminal`, then
  `kera mcp --target http://127.0.0.1:3000`

`kera-mcp` is the dedicated lightweight MCP package. `kera-terminal` owns the shared `kera`
command for `kera mcp`, `kera listen`, `kera ui`, and the other terminal commands.
Check that `kera --help` lists `mcp` and that your MCP client can find the chosen command on
its `PATH`. If an older global install of `kera-mcp` already provides `kera`, remove that
global install or upgrade it to a version with the `kera-mcp` binary before installing `kera-terminal`.
Run one MCP instance per capture port. See [Configuration](CONFIGURATION.md) for flags
and `KERA_*` environment variables.
Supply the required upstream URL with `--target` or `KERA_TARGET_URL`. To change the default
proxy bind of `127.0.0.1:4000`, use `--host`/`KERA_LISTEN_HOST` and `--port`/`KERA_LISTEN_PORT`.
Flags take precedence over their environment variables; `KERA_REDACTION_POLICY` is environment-only
when launching the MCP process.

## Claude Code

On Claude Code v2.1.275 or later, install the plugin in one command:

```text
/plugin install kera --marketplace mcdavidobioha/kera
```

The plugin runs `npx -y kera-mcp` and defaults to `KERA_TARGET_URL=http://localhost:3000`
and `KERA_TUNNEL=false`.
Set these variables in the environment that launches Claude Code to override the defaults.
Use `/mcp` to check the connection and `/kera:kera` to load the Kera skill.
The plugin installs `kera-mcp@0.3.0` or later, which includes `get_tunnel_url` and the `--tunnel` option.

### Connect the MCP package or global CLI

Register the dedicated npm package:

```bash
claude mcp add --transport stdio kera -- npx -y kera-mcp --target http://127.0.0.1:3000
```

To use the umbrella CLI instead, install `kera-terminal` globally and register `kera mcp`:

```bash
claude mcp add --transport stdio kera -- kera mcp --target http://127.0.0.1:3000
```

The zero-install command corresponds to this stdio configuration:

```json
{
  "mcpServers": {
    "kera": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "kera-mcp", "--target", "http://127.0.0.1:3000"]
    }
  }
}
```

Use `/mcp` to check the connection. To run from a repository checkout, see
[Run Kera from a source checkout](DEVELOPMENT.md#run-kera-from-a-source-checkout).

## External webhook delivery

Add `--tunnel` to the server arguments or set `KERA_TUNNEL=true` in its environment, then
restart the MCP server. Kera uses `KERA_CLOUDFLARED_PATH` or a system executable on `PATH`
when available. Otherwise the included wrapper downloads and caches the native executable on
first use. See [configuration](CONFIGURATION.md) for resolution and troubleshooting.
Keep the listener bound to its default
`127.0.0.1` address. Call `get_tunnel_url` with no arguments. When it returns `enabled: true`,
append your webhook route, such as `/webhooks/stripe`, to the returned HTTPS URL and use that as
the provider's endpoint. The result includes `provider: "cloudflared"` and `targetUrl`,
with recognized query credentials masked.

If the response says startup is in progress, call the tool again shortly. If startup failed,
check the MCP client's stderr logs and restart the server after addressing the issue; the local
proxy continues to work. Quick Tunnel URLs change between sessions. See the
[exposure implications](SECURITY.md#public-tunnels) before enabling one.

## Codex

Register the server with the Codex CLI. It writes the entry to `~/.codex/config.toml`, which the
CLI and the IDE extension both read.

```bash
codex mcp add kera -- npx -y kera-mcp --target http://127.0.0.1:3000
```

To edit the file yourself, add this table to `~/.codex/config.toml`, or to `.codex/config.toml`
in a trusted project:

```toml
[mcp_servers.kera]
command = "npx"
args = ["-y", "kera-mcp", "--target", "http://127.0.0.1:3000"]
```

With the global umbrella CLI installed, use `command = "kera"` and
`args = ["mcp", "--target", "http://127.0.0.1:3000"]`.

## Cursor

Add the entry to `.cursor/mcp.json` for the project, or `~/.cursor/mcp.json` for your user.

```json
{
  "mcpServers": {
    "kera": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "kera-mcp"],
      "env": {
        "KERA_TARGET_URL": "http://127.0.0.1:3000",
        "KERA_LISTEN_PORT": "4000"
      }
    }
  }
}
```

With the global umbrella CLI installed, replace the command and arguments with
`"command": "kera"` and `"args": ["mcp"]`.

## Windsurf

In Cascade’s MCP menu, choose **Open MCP config file** and add the following entry to the
`mcp_config.json` it opens. Refresh the MCP server list.

```json
{
  "mcpServers": {
    "kera": {
      "command": "kera",
      "args": ["mcp", "--target", "http://127.0.0.1:3000"]
    }
  }
}
```

For zero-install setup, use the `command` and `args` from the Claude Code JSON example.

## Claude Desktop

Add the `mcpServers` entry from the Claude Code JSON example to `claude_desktop_config.json`
and restart Claude Desktop. To use the globally installed CLI, set `"command": "kera"` and
`"args": ["mcp", "--target", "http://127.0.0.1:3000"]`.

## Cline

Open **MCP Servers → Configure → Configure MCP Servers** and add the entry to
`cline_mcp_settings.json`.

```json
{
  "mcpServers": {
    "kera": {
      "command": "npx",
      "args": ["-y", "kera-mcp", "--target", "http://127.0.0.1:3000"],
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

## Verify the connection

With the MCP client connected, send a test request to `http://127.0.0.1:4000` instead of
your app’s port. Call `list_requests`, then pass the returned ID to `inspect_request`.
The proxy port is for application traffic; the client exchanges MCP messages over stdin and
stdout. Look at the client's MCP logs for startup errors on stderr. If startup reports
`EADDRINUSE`, stop the other process or choose another `--port`.

| Tool              | Inputs                                                                                                                | Behavior                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `list_requests`   | `limit?`, `status?`, `provider?`, `path_contains?`, `method?`, `since_minutes?`, `failed?`, `search?`, `search_body?` | Lists compact summaries, flagged captures first; use a [provider name](PROVIDERS.md) to filter detected webhooks. |
| `inspect_request` | `id`, `raw?`                                                                                                          | Shows a bounded capture, redacted by default, with a `failureHint` heuristic for failed captures.                 |
| `replay_request`  | `id`, `override_body?`, `override_headers?`                                                                           | Replays once against the configured origin. The override body is UTF-8 text, or `null` to remove it.              |
| `diff_payloads`   | `id_a`, `id_b`                                                                                                        | Compares two captured JSON request bodies and masks sensitive values.                                             |
| `export_request`  | `id`                                                                                                                  | Returns a redacted curl command for one capture. Sends nothing.                                                   |
| `delete_request`  | `id`, `confirm?`                                                                                                      | Previews one capture and deletes it only with `confirm: true`.                                                    |
| `clear_traffic`   | `older_than_minutes?`, `confirm?`                                                                                     | Returns the scope and deletes nothing until called with `confirm: true`.                                          |
| `get_tunnel_url`  | —                                                                                                                     | Returns the public HTTPS URL or actionable status about the tunnel.                                               |
| `get_status`      | —                                                                                                                     | Lists running Kera instances in the server's data directory, with URLs and uptime.                                |
| `stop_server`     | `port?`, `pid?`, `include_self?`, `confirm?`                                                                          | Previews matching instances. Ask for approval before calling again with `confirm: true`.                          |

`stop_server` matches either a proxy or dashboard port and defaults to all other registered
instances in the same data directory. It never stops its own MCP session unless
`include_self: true` and `confirm: true` are both set. In that case it sends the response
with `selfShutdownScheduled: true` before shutting down. A confirmed stop that times out
does not force-kill the process.

For `clear_traffic`, omit `older_than_minutes` to select all captures. Review the reported
scope before confirming with the same arguments. Confirmed calls return the scope and exact
`deletedCount` on success; an operational error still reports the requested scope. Ask before
replaying requests with external side effects.

Omit `override_body` to replay a complete captured body byte for byte. Truncated or interrupted
uploads require an override. If a replay changes a signed webhook body, check `warnings` for
`SIGNATURE_MAY_BE_INVALID` before interpreting the upstream response.

`diff_payloads` accepts complete UTF-8 JSON request bodies with no content encoding other than
`identity`.

## Directory & Registry Listings

Kera is published in the public MCP directories:

- **Glama:** [glama.ai/mcp/servers/mcdavidobioha/kera](https://glama.ai/mcp/servers/mcdavidobioha/kera) —
  hosted listing with tool schemas, an online inspector, and the Glama MCP server badge.
- **mcprush:** [mcprush.com/mcdavidobioha/kera-mcp](https://mcprush.com/mcdavidobioha/kera-mcp) —
  directory listing for `kera-mcp`.
- **Official MCP Registry:** `io.github.mcdavidobioha/kera` — the registry entry declared in
  [`server.json`](../server.json). Clients install the version pinned in the published registry
  entry, which is updated separately from npm.
- **npm:** [`kera-mcp`](https://www.npmjs.com/package/kera-mcp) and
  [`kera-terminal`](https://www.npmjs.com/package/kera-terminal) — the current npm releases.

To confirm the installed release includes tunneling, check that `tools/list` includes
`get_tunnel_url`; it is available from `kera-mcp@0.3.0` onward.
