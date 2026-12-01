import { parseArgs } from 'node:util';

export const mcpHelp = `Usage: kera-mcp [options]

  --target <url>       Upstream HTTP(S) URL (required, or set KERA_TARGET_URL)
  --host <address>     Proxy bind address (default: 127.0.0.1)
  --port <number>      Proxy listen port (default: 4000)
  --tunnel             Enable a public Cloudflare Quick Tunnel
  --data-dir <path>    Local capture directory (default: ~/.kera)
  --max-requests <n>   Maximum retained captures (default: 1000)
  --max-body-bytes <n>  Capture limit per body (default: 1048576)
  --log-level <level>  error, warn, info, or debug (default: info)
  -h, --help           Show this help
  -v, --version        Show the MCP package version`;

export function parseStartupArguments(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      target: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      'data-dir': { type: 'string' },
      'max-requests': { type: 'string' },
      'max-body-bytes': { type: 'string' },
      'log-level': { type: 'string' },
      tunnel: { type: 'boolean' },
    },
    strict: true,
  });
  return {
    targetUrl: values.target,
    listenPort: values.port,
    listenHost: values.host,
    dataDir: values['data-dir'],
    maxStoredRequests: values['max-requests'],
    maxBodyBytes: values['max-body-bytes'],
    logLevel: values['log-level'],
    tunnel: values.tunnel,
  };
}
