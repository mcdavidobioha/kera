import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  closeProxy,
  DASHBOARD_HOST,
  headerMapSchema,
  listRuntimeInstances,
  loadUiPort,
  MAX_REPLAY_BYTES,
  requestIdSchema,
  runtimePidSchema,
  setRuntimeTunnel,
  statusSchema,
  stopRuntimeInstances,
  type KeraService,
} from '@kera-internal/core';
import { z } from 'zod';
import { trafficEvents } from './events.js';

const listQuery = z
  .object({
    search: z.string().min(1).max(512).optional(),
    path: z.string().min(1).max(512).optional(),
    provider: z.string().min(1).max(100).optional(),
    replays: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    limit: z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(1000))
      .optional(),
    status: z
      .union([
        z
          .string()
          .regex(/^\d{3}$/)
          .transform(Number)
          .pipe(statusSchema),
        z.string().regex(/^[1-5]xx$/i),
        z.literal('none'),
      ])
      .optional(),
    before_timestamp: z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.number().int().nonnegative())
      .optional(),
    before_id: requestIdSchema.optional(),
  })
  .strict()
  .refine(
    ({ before_timestamp, before_id }) =>
      (before_timestamp === undefined) === (before_id === undefined),
  );
const inspectQuery = z.object({ raw: z.enum(['true', 'false']).optional() }).strict();
const diffQuery = z.object({ id_a: requestIdSchema, id_b: requestIdSchema }).strict();
const replayBody = z
  .object({
    overrideBody: z.string().nullable().optional(),
    overrideHeaders: headerMapSchema.optional(),
  })
  .strict();
const clearBody = z.object({ confirm: z.literal(true) }).strict();
const stopBody = clearBody;
const tunnelBody = z.object({ enabled: z.boolean() }).strict();
const flagBody = z.object({ flagged: z.boolean() }).strict();
const maxJsonBytes = MAX_REPLAY_BYTES + 64 * 1024;

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ApiError(400, 'INVALID_INPUT', 'Check the dashboard request parameters.');
  }
  return result.data;
}

function query(requestUrl: URL): Record<string, string> {
  const entries = [...requestUrl.searchParams];
  if (new Set(entries.map(([key]) => key)).size !== entries.length) {
    throw new ApiError(400, 'INVALID_INPUT', 'Query parameters may not be repeated.');
  }
  return Object.fromEntries(entries);
}

function captureId(value: string): string {
  try {
    return parse(requestIdSchema, decodeURIComponent(value));
  } catch {
    throw new ApiError(400, 'INVALID_INPUT', 'Specify a valid capture ID.');
  }
}

async function jsonBody(request: IncomingMessage, limit: number): Promise<unknown> {
  const length = request.headers['content-length'];
  if (length === '0' || (length === undefined && !request.headers['transfer-encoding'])) return {};
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'INVALID_CONTENT_TYPE', 'Send a JSON request body.');
  }
  const tooLarge = new ApiError(413, 'BODY_TOO_LARGE', 'The dashboard request body is too large.');
  if (length !== undefined && Number(length) > limit) throw tooLarge;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)),
    ) as unknown;
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Send a valid UTF-8 JSON request body.');
  }
}

function send(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function errorStatus(code: string): number {
  switch (code) {
    case 'REQUEST_NOT_FOUND':
    case 'INSTANCE_NOT_FOUND':
    case 'TUNNEL_UNAVAILABLE':
      return 404;
    case 'DESTINATION_BLOCKED':
      return 403;
    case 'REPLAY_UNAVAILABLE':
      return 409;
    case 'REQUEST_TOO_LARGE':
      return 413;
    case 'REPLAY_TIMEOUT':
    case 'STOP_TIMEOUT':
      return 504;
    case 'STOP_UNAVAILABLE':
    case 'UPSTREAM_ERROR':
    case 'UNSAFE_REDIRECT':
    case 'RESPONSE_TOO_LARGE':
      return 502;
    case 'OPERATION_FAILED':
    case 'CAPTURE_FAILED':
      return 500;
    default:
      return 422;
  }
}

function validateBrowserRequest(request: IncomingMessage, port: number) {
  const [host, extraHost] = request.headersDistinct.host ?? [];
  const suffix = port === 80 ? '' : `:${String(port)}`;
  const [origin, extraOrigin] = request.headersDistinct.origin ?? [];
  const mutating = request.method === 'POST' || request.method === 'DELETE';
  if (
    extraHost !== undefined ||
    extraOrigin !== undefined ||
    (host !== `localhost${suffix}` &&
      host !== `${DASHBOARD_HOST}${suffix}` &&
      !(port === 80 && (host === 'localhost:80' || host === `${DASHBOARD_HOST}:80`))) ||
    (origin !== undefined &&
      origin !== `http://${port === 80 ? host.replace(/:80$/, '') : host}`) ||
    request.headers['x-kera-hop'] !== undefined ||
    (mutating &&
      (origin === undefined ||
        request.headersDistinct['x-kera-ui']?.length !== 1 ||
        request.headers['x-kera-ui'] !== '1'))
  ) {
    throw new ApiError(403, 'FORBIDDEN', 'Use the dashboard from its local origin.');
  }
}

export interface DashboardContext {
  version: string;
  proxyAddress: string | null;
  targetUrl: string | null;
  dataDir: string;
  maxStoredRequests: number;
}

const defaultContext: DashboardContext = {
  version: '0.0.0-dev',
  proxyAddress: null,
  targetUrl: null,
  dataDir: '',
  maxStoredRequests: 1000,
};

interface DashboardOptions {
  port?: number;
  assetsDirectory?: URL;
  context?: DashboardContext;
  runtime?: { dataDir: string; stopSelf: () => void };
}

const tunnelStateLabels = {
  idle: 'off',
  starting: 'starting',
  active: 'on',
  failed: 'failed',
} as const;

// A standalone dashboard never guesses: it controls a tunnel only when one proxy owns it.
async function tunnelHost(dataDir: string) {
  const hosts = (await listRuntimeInstances(dataDir)).filter(
    ({ mode, proxyUrl, tunnelState }) =>
      mode === 'listen' && proxyUrl !== null && tunnelState !== null,
  );
  const own = hosts.filter(({ pid }) => pid === process.pid);
  return own.length === 1 ? own[0] : hosts.length === 1 ? hosts[0] : undefined;
}

export async function startDashboard(
  service: KeraService,
  {
    port = loadUiPort(),
    assetsDirectory,
    context = defaultContext,
    runtime,
  }: DashboardOptions = {},
) {
  const listenPort = loadUiPort(String(port));
  const directory = assetsDirectory ?? new URL('../ui/', import.meta.url);
  const assets = new Map(
    await Promise.all([
      asset('/', 'index.html', 'text/html; charset=utf-8'),
      ...[
        'app.js',
        'shared.js',
        'stream.js',
        'inspector.js',
        'diff.js',
        'providers.js',
        'icons.js',
        'address-pill.js',
        'session.js',
        'tunnel-switch.js',
        'event-names.js',
        'request-list-model.js',
        'agent-prompt.js',
        'outcome-copy.js',
        'json-view.js',
        'first-run.js',
      ].map((file) => asset(`/${file}`, file, 'text/javascript; charset=utf-8')),
      ...[
        'dm-sans-latin-variable.woff2',
        'ibm-plex-mono-latin-400.woff2',
        'ibm-plex-mono-latin-500.woff2',
      ].map((file) => asset(`/fonts/${file}`, `fonts/${file}`, 'font/woff2')),
      asset('/style.css', 'style.css', 'text/css; charset=utf-8'),
      ...['dark', 'light'].flatMap((theme) =>
        [`kera-icon-${theme}.svg`, `kera-logo-${theme}.svg`].map((file) =>
          asset(
            `/${file}`,
            file,
            'image/svg+xml',
            assetsDirectory ? undefined : new URL(`../../../assets/logos/${file}`, import.meta.url),
          ),
        ),
      ),
    ]).catch(() => {
      throw new Error(
        'Kera dashboard assets could not be loaded. Rebuild or reinstall kera-terminal.',
      );
    }),
  );
  const events = trafficEvents(service, context);
  const pending = new Set<Promise<void>>();
  const server = createServer(
    { requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 1_000 },
    (request, response) => {
      const task = handle(request, response);
      pending.add(task);
      void task.then(() => {
        pending.delete(task);
      });
    },
  );
  server.listen(listenPort, DASHBOARD_HOST);
  try {
    await once(server, 'listening');
  } catch {
    throw new Error(
      `Kera dashboard could not listen on ${DASHBOARD_HOST}:${String(listenPort)}. Check --ui-port / KERA_UI_PORT.`,
    );
  }
  let closing: Promise<void> | undefined;
  return {
    url: `http://${DASHBOARD_HOST}:${String(listenPort)}`,
    close() {
      closing ??= (async () => {
        events.close();
        try {
          await closeProxy(server);
        } finally {
          await Promise.all(pending);
        }
      })();
      return closing;
    },
  };

  async function asset(
    route: string,
    file: string,
    contentType: string,
    url = new URL(file, directory),
  ) {
    return [route, { contentType, body: await readFile(url) }] as const;
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      validateBrowserRequest(request, listenPort);
      if (
        !request.url?.startsWith('/') ||
        request.url.startsWith('//') ||
        request.url.includes('\\')
      ) {
        throw new ApiError(400, 'INVALID_INPUT', 'Use a dashboard-relative URL.');
      }
      const url = new URL(request.url, 'http://127.0.0.1');
      const { pathname } = url;
      if (request.method === 'GET') {
        const staticAsset = assets.get(pathname);
        if (staticAsset) {
          response
            .writeHead(200, { 'Content-Type': staticAsset.contentType })
            .end(staticAsset.body);
          return;
        }
        if (pathname === '/api/requests') {
          const { status, path, before_timestamp, before_id, ...filters } = parse(
            listQuery,
            query(url),
          );
          const statusFilter =
            status === 'none'
              ? { status: null }
              : typeof status === 'string'
                ? { statusFamily: Number(status[0]) }
                : { status };
          send(response, 200, {
            requests: service.listRequests({
              ...filters,
              ...statusFilter,
              pathContains: path,
              searchBody: filters.search !== undefined,
              ...(before_timestamp !== undefined && before_id !== undefined
                ? { before: { timestamp: before_timestamp, id: before_id } }
                : {}),
            }),
            replayEnabled: service.replayEnabled,
            total: service.countRequests(),
            flagged: service.countFlaggedRequests(),
          });
          return;
        }
        if (pathname === '/api/tunnel' && runtime) {
          const host = await tunnelHost(runtime.dataDir);
          send(response, 200, {
            available: host?.listenHost === '127.0.0.1',
            state: host?.tunnelState ? tunnelStateLabels[host.tunnelState] : 'off',
            url: host?.tunnelUrl ?? null,
          });
          return;
        }
        if (pathname === '/api/instances' && runtime) {
          const instances = await listRuntimeInstances(runtime.dataDir);
          send(response, 200, {
            instances: instances.map((instance) => ({
              ...instance,
              current: instance.pid === process.pid,
            })),
          });
          return;
        }
        if (pathname === '/api/diff') {
          const { id_a, id_b } = parse(diffQuery, query(url));
          const result = service.diffPayloads(id_a, id_b);
          send(response, result.ok ? 200 : errorStatus(result.error.code), result);
          return;
        }
        if (pathname === '/api/events') {
          if (!events.connect(response)) {
            throw new ApiError(503, 'STREAM_LIMIT', 'Too many dashboard live streams are open.');
          }
          return;
        }
        const curl = /^\/api\/requests\/([^/]+)\/curl$/.exec(pathname)?.[1];
        if (curl) {
          const result = service.getRequestCurl(captureId(curl));
          send(response, result.ok ? 200 : errorStatus(result.error.code), result);
          return;
        }
        const capture = /^\/api\/requests\/([^/]+)$/.exec(pathname)?.[1];
        if (capture) {
          const { raw } = parse(inspectQuery, query(url));
          const result = service.inspectRequest(captureId(capture), { raw: raw === 'true' });
          send(response, result.ok ? 200 : errorStatus(result.error.code), result);
          return;
        }
      }
      if (request.method === 'DELETE' && pathname === '/api/requests') {
        if (
          request.headersDistinct['x-kera-confirm']?.length !== 1 ||
          request.headers['x-kera-confirm'] !== 'clear'
        ) {
          throw new ApiError(
            400,
            'CONFIRMATION_REQUIRED',
            'Confirm that all captures should be deleted.',
          );
        }
        parse(clearBody, await jsonBody(request, 1024));
        const result = service.clearTraffic();
        send(response, 'error' in result ? errorStatus(result.error.code) : 200, result);
        return;
      }
      const stop = /^\/api\/instances\/([^/]+)\/stop$/.exec(pathname)?.[1];
      if (request.method === 'POST' && stop && runtime) {
        const pid = parse(runtimePidSchema, /^\d+$/.test(stop) ? Number(stop) : Number.NaN);
        if (
          request.headersDistinct['x-kera-confirm']?.length !== 1 ||
          request.headers['x-kera-confirm'] !== 'stop'
        ) {
          throw new ApiError(400, 'CONFIRMATION_REQUIRED', 'Confirm that the process should stop.');
        }
        parse(stopBody, await jsonBody(request, 1024));
        const notFound = new ApiError(
          404,
          'INSTANCE_NOT_FOUND',
          'No responding Kera process has that PID. Check kera status.',
        );
        if (pid === process.pid) {
          if ((await listRuntimeInstances(runtime.dataDir, { pid })).length === 0) throw notFound;
          response.once('finish', runtime.stopSelf);
          send(response, 200, { ok: true, state: 'stopping', current: true });
          return;
        }
        const [result] = (await stopRuntimeInstances(runtime.dataDir, { pid }, false)).results;
        if (!result) throw notFound;
        if (result.state === 'timeout') {
          throw new ApiError(
            504,
            'STOP_TIMEOUT',
            'The process accepted the stop but is still running.',
          );
        }
        if (result.state === 'unavailable') {
          throw new ApiError(502, 'STOP_UNAVAILABLE', 'Kera could not reach that process.');
        }
        send(response, 200, { ok: true, state: 'stopped' });
        return;
      }
      if (request.method === 'POST' && pathname === '/api/tunnel' && runtime) {
        const { enabled } = parse(tunnelBody, await jsonBody(request, 1024));
        if (
          enabled &&
          (request.headersDistinct['x-kera-confirm']?.length !== 1 ||
            request.headers['x-kera-confirm'] !== 'public')
        ) {
          throw new ApiError(
            400,
            'CONFIRMATION_REQUIRED',
            'Confirm that the public URL should be turned on.',
          );
        }
        const host = await tunnelHost(runtime.dataDir);
        const outcome = host
          ? await setRuntimeTunnel(runtime.dataDir, host.pid, enabled)
          : 'not-found';
        if (outcome === 'unavailable') {
          throw new ApiError(
            502,
            'TUNNEL_CONTROL_FAILED',
            'Kera could not reach the process that owns the proxy.',
          );
        }
        if (outcome !== 'accepted') {
          throw new ApiError(
            404,
            'TUNNEL_UNAVAILABLE',
            'No Kera proxy here can start a public URL.',
          );
        }
        send(response, 200, { ok: true });
        return;
      }
      const flag = /^\/api\/requests\/([^/]+)\/flag$/.exec(pathname)?.[1];
      if (request.method === 'POST' && flag) {
        const id = captureId(flag);
        const { flagged } = parse(flagBody, await jsonBody(request, 1024));
        const result = service.setRequestFlag(id, flagged);
        send(response, result.ok ? 200 : errorStatus(result.error.code), result);
        return;
      }
      const replay = /^\/api\/requests\/([^/]+)\/replay$/.exec(pathname)?.[1];
      if (request.method === 'POST' && replay) {
        const id = captureId(replay);
        const { overrideBody, overrideHeaders } = parse(
          replayBody,
          await jsonBody(request, maxJsonBytes),
        );
        const result = await service.replayRequest(
          id,
          {
            ...(overrideBody === undefined ? {} : { overrideBody }),
            ...(overrideHeaders === undefined ? {} : { overrideHeaders }),
          },
          { listenHost: DASHBOARD_HOST, listenPort },
        );
        const inspection = result.id ? service.inspectRequest(result.id) : undefined;
        send(response, result.ok ? 200 : errorStatus(result.error.code), {
          ...result,
          ...(inspection?.ok ? { exchange: inspection.request } : {}),
        });
        return;
      }
      throw new ApiError(404, 'NOT_FOUND', 'Dashboard route not found.');
    } catch (error) {
      const failure =
        error instanceof ApiError
          ? error
          : new ApiError(500, 'OPERATION_FAILED', 'Kera could not complete the dashboard request.');
      if (!(error instanceof ApiError) && !response.destroyed) console.error(failure.message);
      if (!response.headersSent && !response.destroyed) {
        response.setHeader('Connection', 'close');
        send(response, failure.status, {
          ok: false,
          error: { code: failure.code, message: failure.message },
        });
      } else {
        response.destroy();
      }
    }
  }
}
