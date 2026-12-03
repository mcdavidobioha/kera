import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { redactUrl } from '../redaction/redact.js';
import { DASHBOARD_HOST, isListenHost, parseTargetUrl } from './config.js';
import { DEFAULT_DATA_DIR, ensureDataDir } from './paths.js';

export const runtimePidSchema = z.number().int().min(1).max(2_147_483_647);
export const runtimePortSchema = z.number().int().min(1).max(65_535);
const tunnelUrlSchema = z
  .string()
  .regex(/^https:\/\/[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.trycloudflare\.com$/i);
const metadataSchema = z
  .object({
    pid: runtimePidSchema,
    mode: z.enum(['mcp', 'listen', 'ui']),
    listenHost: z.string().refine(isListenHost),
    listenPort: runtimePortSchema,
    uiPort: runtimePortSchema.optional(),
    targetUrl: z
      .string()
      .max(4096)
      .refine((value) => {
        try {
          parseTargetUrl(value);
          return true;
        } catch {
          return false;
        }
      })
      .optional(),
    startedAt: z.number().int().positive(),
    dashboardEnabled: z.boolean().optional(),
    tunnelEnabled: z.boolean().optional(),
    dataDir: z.string().min(1).max(4096).optional(),
  })
  .strict();
const entrySchema = metadataSchema.extend({
  controlPort: runtimePortSchema,
  key: z.string().regex(/^[a-f0-9]{64}$/),
  tunnelUrl: tunnelUrlSchema.optional(),
});
type Entry = z.output<typeof entrySchema>;
type Metadata = z.output<typeof metadataSchema>;
type LocatedEntry = { path: string; entry: Entry };
type Match = LocatedEntry & { instance: RuntimeInstance };
const tunnelStateSchema = z.enum(['idle', 'starting', 'active', 'failed']);
type TunnelState = z.output<typeof tunnelStateSchema>;
export interface RuntimeTunnelControl {
  state(): TunnelState;
  start(): void;
  stop(): void;
}
type RuntimeInstance = Metadata & {
  proxyUrl: string | null;
  dashboardUrl: string | null;
  tunnelUrl: string | null;
  tunnelState: TunnelState | null;
  uptimeMs: number;
};
/** What `kera restart` needs to start a replacement. Never exposed through the public view. */
export interface RuntimeLaunch {
  mode: 'listen' | 'ui';
  targetUrl?: string;
  listenHost: string;
  listenPort: number;
  uiPort?: number;
  dashboardEnabled: boolean;
  tunnelEnabled: boolean;
  dataDir: string;
}
export interface RuntimeFilter {
  port?: number | undefined;
  pid?: number | undefined;
  excludePid?: number | undefined;
}

const controlTimeoutMs = 750;
const stopTimeoutMs = 3000;
const maxRememberedNonces = 1024;
const entryName = (entry: Entry) => `${String(entry.pid)}-${entry.key.slice(0, 32)}.json`;

function runtimeDirectory(dataDir = process.env.KERA_DATA_DIR ?? DEFAULT_DATA_DIR): string {
  return ensureDataDir(join(ensureDataDir(dataDir), 'instances'));
}

function safeTarget(value: string): string {
  const target = parseTargetUrl(value);
  target.hash = '';
  const redacted = redactUrl(target.href);
  return redacted.length <= 4096 ? redacted : target.origin;
}

function authenticated(received: unknown, expected: string): boolean {
  return (
    typeof received === 'string' &&
    /^[a-f0-9]{64}$/.test(received) &&
    timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'))
  );
}

type ControlAction = 'GET' | 'POST' | 'TUNNEL-ON' | 'TUNNEL-OFF';
const controlRoutes: Record<ControlAction, { method: 'GET' | 'POST'; path: string }> = {
  GET: { method: 'GET', path: '/instance' },
  POST: { method: 'POST', path: '/instance' },
  'TUNNEL-ON': { method: 'POST', path: '/tunnel/on' },
  'TUNNEL-OFF': { method: 'POST', path: '/tunnel/off' },
};

// The proof names the action, so a proof captured for one command cannot trigger another.
function proof(key: string, role: 'client' | 'server', action: string, nonce: string): string {
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`${role}:${action}:${nonce}`)
    .digest('hex');
}

function writeEntry(path: string, entry: Entry): void {
  const staging = `${path}.tmp`;
  const fd = openSync(staging, 'wx', 0o600);
  try {
    try {
      if (process.platform !== 'win32') fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify(entry));
    } finally {
      closeSync(fd);
    }
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

export function signalRuntimeShutdown(onWindows: () => void): void {
  // Windows does not deliver POSIX signal handlers for process.kill(..., 'SIGTERM').
  if (process.platform === 'win32') onWindows();
  else process.kill(process.pid, 'SIGTERM');
}

export async function registerRuntimeInstance(
  dataDir: string,
  settings: Omit<Metadata, 'pid' | 'startedAt'>,
  shutdown: () => void,
  tunnelControl?: RuntimeTunnelControl,
): Promise<{ updateTunnelUrl(url: string | null): void; close(): Promise<void> }> {
  // Only a loopback proxy can be tunneled, so only it is offered tunnel control.
  const tunnel = settings.listenHost === '127.0.0.1' ? tunnelControl : undefined;
  const directory = runtimeDirectory(dataDir);
  const metadata = metadataSchema.parse({
    ...settings,
    ...(settings.targetUrl ? { targetUrl: safeTarget(settings.targetUrl) } : {}),
    pid: process.pid,
    startedAt: Date.now(),
  });
  const key = randomBytes(32).toString('hex');
  let stopping = false;
  let closing = false;
  let tunnelUrl: string | undefined;
  // A request that was captured on the loopback interface cannot be sent again.
  const usedNonces = new Set<string>();
  const server = createServer(
    { headersTimeout: 1000, requestTimeout: 1000, connectionsCheckingInterval: 1000 },
    (request, response) => {
      const method = request.method ?? '';
      const nonce = request.headers['x-kera-nonce'];
      response.setHeader('Connection', 'close');
      const action = (Object.keys(controlRoutes) as ControlAction[]).find(
        (name) => controlRoutes[name].method === method && controlRoutes[name].path === request.url,
      );
      if (
        action === undefined ||
        (action.startsWith('TUNNEL') && (tunnel === undefined || stopping)) ||
        typeof nonce !== 'string' ||
        !/^[a-f0-9]{32}$/.test(nonce) ||
        !authenticated(request.headers['x-kera-proof'], proof(key, 'client', action, nonce))
      ) {
        response.writeHead(404).end();
        return;
      }
      if (usedNonces.has(nonce)) {
        response.writeHead(404).end();
        return;
      }
      usedNonces.add(nonce);
      if (usedNonces.size > maxRememberedNonces) {
        usedNonces.delete(usedNonces.values().next().value as string);
      }
      response.setHeader('X-Kera-Proof', proof(key, 'server', action, nonce));
      if (action === 'GET') {
        if (tunnelUrl) response.setHeader('X-Kera-Tunnel-URL', tunnelUrl);
        if (tunnel) response.setHeader('X-Kera-Tunnel-State', tunnel.state());
        response.writeHead(204).end();
        return;
      }
      if (action === 'TUNNEL-ON' || action === 'TUNNEL-OFF') {
        response.writeHead(204).end(() => {
          if (action === 'TUNNEL-ON') tunnel?.start();
          else tunnel?.stop();
        });
        return;
      }
      response.writeHead(204).end(() => {
        if (!stopping) {
          stopping = true;
          signalRuntimeShutdown(shutdown);
        }
      });
    },
  );

  server.listen(0, DASHBOARD_HOST);
  await once(server, 'listening');
  let path: string;
  let entry: Entry;
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Could not open Kera runtime control.');
    entry = { ...metadata, key, controlPort: address.port };
    path = join(directory, entryName(entry));
    writeEntry(path, entry);
  } catch (error) {
    server.close();
    throw error;
  }

  return {
    updateTunnelUrl(url) {
      if (closing) return;
      tunnelUrl = tunnelUrlSchema.safeParse(url).data;
      try {
        writeEntry(path, { ...entry, tunnelUrl });
      } catch {
        console.error('Kera could not update its runtime tunnel URL.');
      }
    },
    async close() {
      stopping = true;
      closing = true;
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      server.closeAllConnections();
      await closed;
      rmSync(path, { force: true });
    },
  };
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return true;
    throw error;
  }
}

function readEntry(path: string): Entry | undefined {
  let fd: number;
  try {
    if (!lstatSync(path).isFile()) return undefined;
    fd = openSync(
      path,
      constants.O_RDONLY |
        (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP') return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 8192) return undefined;
    if (
      process.platform !== 'win32' &&
      ((stat.mode & 0o7777) !== 0o600 || stat.uid !== process.geteuid?.())
    )
      return undefined;
    const result = entrySchema.safeParse(JSON.parse(readFileSync(fd, 'utf8')));
    return result.success ? result.data : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  } finally {
    closeSync(fd);
  }
}

function findEntries(directory: string, filter: RuntimeFilter): LocatedEntry[] {
  const matches: LocatedEntry[] = [];
  for (const name of readdirSync(directory)) {
    if (!/^[1-9]\d{0,9}-[a-f0-9]{32}\.json$/.test(name)) continue;
    const path = join(directory, name);
    const entry = readEntry(path);
    if (!entry || name !== entryName(entry)) continue;
    if (!pidAlive(entry.pid)) {
      rmSync(path, { force: true });
      continue;
    }
    if (entry.pid === filter.excludePid || (filter.pid !== undefined && entry.pid !== filter.pid))
      continue;
    if (
      filter.port !== undefined &&
      filter.port !== entry.listenPort &&
      filter.port !== entry.uiPort
    )
      continue;
    matches.push({ path, entry });
  }
  return matches;
}

async function control(
  entry: Entry,
  action: ControlAction,
): Promise<{ tunnelUrl: string | null; tunnelState: TunnelState | null } | undefined> {
  const nonce = randomBytes(16).toString('hex');
  const { method, path } = controlRoutes[action];
  return await new Promise((resolve) => {
    const req = request(
      {
        hostname: DASHBOARD_HOST,
        port: entry.controlPort,
        path,
        method,
        agent: false,
        signal: AbortSignal.timeout(controlTimeoutMs),
        headers: {
          'X-Kera-Nonce': nonce,
          'X-Kera-Proof': proof(entry.key, 'client', action, nonce),
        },
      },
      (response) => {
        response.resume();
        if (
          response.statusCode !== 204 ||
          !authenticated(
            response.headers['x-kera-proof'],
            proof(entry.key, 'server', action, nonce),
          )
        ) {
          resolve(undefined);
          return;
        }
        const tunnel = tunnelUrlSchema.safeParse(response.headers['x-kera-tunnel-url']);
        const state = tunnelStateSchema.safeParse(response.headers['x-kera-tunnel-state']);
        resolve({
          tunnelUrl: tunnel.success ? tunnel.data : null,
          tunnelState: state.success ? state.data : null,
        });
      },
    );
    req.once('error', () => {
      resolve(undefined);
    });
    req.end();
  });
}

function instanceView(
  entry: Entry,
  tunnelUrl: string | null,
  tunnelState: TunnelState | null,
): RuntimeInstance {
  const { pid, mode, listenHost, listenPort, uiPort, startedAt } = entry;
  const target = entry.targetUrl === undefined ? undefined : safeTarget(entry.targetUrl);
  const host =
    listenHost.includes(':') && !listenHost.startsWith('[') ? `[${listenHost}]` : listenHost;
  return {
    pid,
    mode,
    listenHost,
    listenPort,
    startedAt,
    ...(target === undefined ? {} : { targetUrl: target }),
    ...(uiPort === undefined ? {} : { uiPort }),
    proxyUrl: mode === 'ui' ? null : `http://${host}:${String(listenPort)}`,
    dashboardUrl: uiPort === undefined ? null : `http://${DASHBOARD_HOST}:${String(uiPort)}`,
    tunnelUrl,
    tunnelState,
    uptimeMs: Math.max(0, Date.now() - startedAt),
  };
}

// The live tunnel state wins over the launch flags: the dashboard can turn the tunnel on or off
// after launch, and a restart should keep what the person chose.
function tunnelWanted(entry: Entry, state: TunnelState | null): boolean {
  if (state === 'active' || state === 'starting') return true;
  if (state === 'idle') return false;
  return entry.tunnelEnabled ?? entry.tunnelUrl !== undefined;
}

function launchSettings(
  entry: Entry,
  dataDir: string,
  tunnelState: TunnelState | null,
): RuntimeLaunch | undefined {
  if (entry.mode === 'mcp') return undefined;
  return {
    mode: entry.mode,
    listenHost: entry.listenHost,
    listenPort: entry.listenPort,
    ...(entry.targetUrl === undefined ? {} : { targetUrl: entry.targetUrl }),
    ...(entry.uiPort === undefined ? {} : { uiPort: entry.uiPort }),
    dashboardEnabled: entry.dashboardEnabled ?? entry.uiPort !== undefined,
    tunnelEnabled: tunnelWanted(entry, tunnelState),
    dataDir: entry.dataDir ?? dataDir,
  };
}

async function findActive(dataDir: string | undefined, filter: RuntimeFilter): Promise<Match[]> {
  const entries = findEntries(runtimeDirectory(dataDir), filter);
  const matches = await Promise.all(
    entries.map(async (located) => {
      const response = await control(located.entry, 'GET');
      return response
        ? {
            ...located,
            instance: instanceView(located.entry, response.tunnelUrl, response.tunnelState),
          }
        : undefined;
    }),
  );
  return matches.filter((match) => match !== undefined).sort((a, b) => a.entry.pid - b.entry.pid);
}

export async function listRuntimeInstances(dataDir?: string, filter: RuntimeFilter = {}) {
  return (await findActive(dataDir, filter)).map(({ instance }) => instance);
}

export async function listRuntimeLaunches(dataDir?: string, filter: RuntimeFilter = {}) {
  const fallback = dataDir ?? process.env.KERA_DATA_DIR ?? DEFAULT_DATA_DIR;
  return (await findActive(dataDir, filter)).flatMap(({ entry, instance }) => {
    const launch = launchSettings(entry, fallback, instance.tunnelState);
    return launch ? [{ instance, launch }] : [];
  });
}

export async function stopRuntimeInstances(
  dataDir: string | undefined,
  filter: RuntimeFilter,
  allowMultiple: boolean,
) {
  const matches = await findActive(dataDir, { ...filter, excludePid: process.pid });
  const instances = matches.map(({ instance }) => instance);
  const ambiguous = matches.length > 1 && !allowMultiple;
  const deadline = performance.now() + stopTimeoutMs;
  const results = ambiguous
    ? []
    : await Promise.all(
        matches.map(async ({ entry, path }) => {
          const accepted = await control(entry, 'POST');
          if (accepted) {
            while (pidAlive(entry.pid)) {
              const remaining = deadline - performance.now();
              if (remaining <= 0) break;
              await delay(Math.min(40, remaining));
            }
          }
          if (!pidAlive(entry.pid)) {
            rmSync(path, { force: true });
            return { pid: entry.pid, state: 'stopped' as const };
          }
          return {
            pid: entry.pid,
            state: accepted ? ('timeout' as const) : ('unavailable' as const),
          };
        }),
      );
  return { instances, ambiguous, results };
}

export async function setRuntimeTunnel(
  dataDir: string | undefined,
  pid: number,
  enabled: boolean,
): Promise<'accepted' | 'not-found' | 'unavailable' | 'unsupported'> {
  const [match] = await findActive(dataDir, { pid });
  if (!match) return 'not-found';
  if (match.instance.tunnelState === null || match.entry.listenHost !== '127.0.0.1') {
    return 'unsupported';
  }
  return (await control(match.entry, enabled ? 'TUNNEL-ON' : 'TUNNEL-OFF'))
    ? 'accepted'
    : 'unavailable';
}
