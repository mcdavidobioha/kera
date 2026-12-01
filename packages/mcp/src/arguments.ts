import { parseArgs } from 'node:util';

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
