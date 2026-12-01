import { mkdtempSync, rmSync } from 'node:fs';
import {
  createServer,
  request,
  type IncomingMessage,
  type RequestListener,
  type Server,
} from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KeraService,
  loadConfig,
  openDatabase,
  RequestRepository,
  startProxyServer,
} from '../../packages/mcp/src/index.js';

const host = '127.0.0.1';
const servers = new Set<Server>();
let dataDir: string;
let database: ReturnType<typeof openDatabase>;
let repository: RequestRepository;

function port(server: Server): number {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a listening TCP server');
  expect(address.address).toBe(host);
  return address.port;
}

async function fixture(listener?: RequestListener): Promise<Server> {
  const server = createServer(listener);
  servers.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, host, resolve);
  });
  return server;
}

async function proxy(
  targetPort: number,
  { maxBodyBytes = 1_048_576, upstreamTimeoutMs = 2000 } = {},
): Promise<Server> {
  const config = await loadConfig(
    {
      dataDir,
      targetUrl: `http://${host}:${String(targetPort)}/configured?ignore=1`,
      maxBodyBytes,
    },
    {},
  );
  const server = await startProxyServer({ ...config, listenPort: 0 }, repository, {
    upstreamTimeoutMs,
  });
  servers.add(server);
  return server;
}

function send(
  server: Server,
  {
    method = 'GET',
    path = '/',
    body,
    headers = [],
  }: { method?: string; path?: string; body?: Buffer; headers?: string[] } = {},
) {
  return new Promise<{ response: IncomingMessage; body: Buffer }>((resolve, reject) => {
    const outgoingHeaders = ['host', 'client.example', ...headers];
    if (body && !headers.includes('Transfer-Encoding')) {
      outgoingHeaders.push('content-length', String(body.length));
    }
    const req = request(
      { host, port: port(server), method, path, headers: outgoingHeaders },
      (res) => {
        void buffer(res).then((bytes) => {
          resolve({ response: res, body: bytes });
        }, reject);
      },
    );
    req.maxHeadersCount = 0;
    req.on('error', reject).end(body);
  });
}

function readCapture() {
  const summaries = repository.listSummaries();
  expect(summaries).toHaveLength(1);
  const summary = summaries[0];
  if (!summary) throw new Error('Expected a capture summary');
  const record = repository.getById(summary.id);
  if (!record) throw new Error('Expected a stored capture');
  return record;
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
    server.closeAllConnections();
  });
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-proxy-'));
  database = openDatabase(dataDir);
  repository = new RequestRepository(database, 10);
});

afterEach(async () => {
  await Promise.all([...servers].map(close));
  servers.clear();
  if (database.open) database.close();
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('HTTP reverse proxy and SQLite capture', () => {
  it.each([
    { method: 'GET', body: undefined, contentType: 'text/plain' },
    { method: 'POST', body: Buffer.from(' { "kept" : true }\n'), contentType: 'application/json' },
    {
      method: 'PUT',
      body: Buffer.from([0, 0xff, 0xfe, 0x80]),
      contentType: 'application/octet-stream',
    },
    { method: 'DELETE', body: Buffer.from('delete body'), contentType: 'text/plain' },
    { method: 'GET', body: Buffer.from([0, 0xff]), contentType: 'application/octet-stream' },
  ])(
    'forwards $method with the original target and bytes',
    async ({ method, body, contentType }) => {
      let received:
        { method: string | undefined; url: string | undefined; body: Buffer } | undefined;
      let forwardedLength: string | undefined;
      const upstream = await fixture((req, res) => {
        void buffer(req).then(
          (bytes) => {
            received = { method: req.method, url: req.url, body: bytes };
            forwardedLength = req.headers['content-length'];
            res.writeHead(201, { 'content-type': contentType }).end(bytes);
          },
          () => res.destroy(),
        );
      });
      const server = await proxy(port(upstream));
      const start = Date.now();
      const path = '/hooks/a/../%2f/%2E%2e//';
      const rawQuery = 'key=%2b&key=+&empty=&flag&&escaped=%FF&last=?';
      const url = `${path}?${rawQuery}`;
      const result = await send(server, {
        method,
        path: url,
        ...(body ? { body } : {}),
        headers: ['content-type', contentType],
      });
      expect(received).toEqual({ method, url, body: body ?? Buffer.alloc(0) });
      expect(forwardedLength).toBeUndefined();
      expect(result.response.statusCode).toBe(201);
      expect(result.body).toEqual(body ?? Buffer.alloc(0));
      const captured = readCapture();
      expect(captured).toMatchObject({
        method,
        path,
        rawQuery,
        requestHeaders: { 'content-type': contentType },
        requestBody: body ?? null,
        requestBodySize: body?.length ?? 0,
        requestBodyTruncated: false,
        responseStatus: 201,
        responseHeaders: { 'content-type': contentType },
        responseBody: body ?? null,
        responseBodySize: body?.length ?? 0,
        responseBodyTruncated: false,
        errorMessage: null,
      });
      expect(captured.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(captured.timestamp).toBeGreaterThanOrEqual(start);
      expect(captured.timestamp).toBeLessThanOrEqual(Date.now());
      expect(captured.durationMs).toBeGreaterThanOrEqual(0);
    },
  );

  it('retains repeated headers and strips connection fields in both directions', async () => {
    let received: IncomingMessage | undefined;
    const upstream = await fixture((req, res) => {
      received = req;
      req.resume();
      res
        .writeHead(200, [
          'Connection',
          'keep-alive, X-Response-Only',
          'X-Response-Only',
          'remove',
          'X-Kera-Hop',
          'upstream-private',
          'Proxy-Authenticate',
          'remove',
          'Set-Cookie',
          'a=1; Expires=Wed, 21 Oct 2030 07:28:00 GMT',
          'Set-Cookie',
          'b=2',
          'X-Repeat',
          'first',
          'X-Repeat',
          'second',
        ])
        .end('ok');
    });
    const server = await proxy(port(upstream));
    const { response, body } = await send(server, {
      method: 'POST',
      body: Buffer.from('payload'),
      headers: [
        'Connection',
        'keep-alive, X-Request-Only',
        'Connection',
        'X-Other-Request-Only',
        'X-Request-Only',
        'remove',
        'X-Other-Request-Only',
        'remove',
        'Keep-Alive',
        'timeout=2',
        'Proxy-Authenticate',
        'remove',
        'Proxy-Authorization',
        'remove',
        'Proxy-Connection',
        'remove',
        'TE',
        'trailers',
        'Trailer',
        'x-trailer',
        'Transfer-Encoding',
        'chunked',
        'Trailers',
        'remove',
        'Upgrade',
        'websocket',
        'X-Repeat',
        'first',
        'x-repeat',
        'second',
        'Cookie',
        'a=1',
        'Cookie',
        'b=2',
      ],
    });
    expect(body.toString()).toBe('ok');
    expect(received?.headersDistinct).toMatchObject({
      host: [`${host}:${String(port(upstream))}`],
      'x-kera-hop': ['1'],
      'transfer-encoding': ['chunked'],
      'x-repeat': ['first', 'second'],
      cookie: ['a=1', 'b=2'],
    });
    for (const name of [
      'content-length',
      'keep-alive',
      'proxy-authenticate',
      'proxy-authorization',
      'proxy-connection',
      'te',
      'trailer',
      'trailers',
      'upgrade',
      'x-request-only',
      'x-other-request-only',
    ]) {
      expect(received?.headersDistinct, name).not.toHaveProperty(name);
    }
    expect(received?.headers.connection).not.toContain('X-Request-Only');
    const cookies = ['a=1; Expires=Wed, 21 Oct 2030 07:28:00 GMT', 'b=2'];
    expect(response.headersDistinct).toMatchObject({
      'set-cookie': cookies,
      'x-repeat': ['first', 'second'],
    });
    for (const name of ['x-kera-hop', 'x-response-only', 'proxy-authenticate']) {
      expect(response.headersDistinct).not.toHaveProperty(name);
    }
    expect(readCapture()).toMatchObject({
      requestHeaders: {
        host: 'client.example',
        connection: ['keep-alive, X-Request-Only', 'X-Other-Request-Only'],
        'x-request-only': 'remove',
        'x-repeat': ['first', 'second'],
        'transfer-encoding': 'chunked',
      },
      responseHeaders: {
        'set-cookie': cookies,
        'x-repeat': ['first', 'second'],
        'x-response-only': 'remove',
      },
    });
  });

  it('preserves repeated fields within the HTTP header byte limit', async () => {
    const values = Array.from({ length: 2100 }, () => 'v');
    let received: string[] | undefined;
    const upstream = await fixture((req, res) => {
      received = req.headersDistinct.x;
      res
        .writeHead(
          200,
          values.flatMap((value) => ['y', value]),
        )
        .end();
    });
    upstream.maxHeadersCount = 0;
    const { response } = await send(await proxy(port(upstream)), {
      headers: values.flatMap((value) => ['x', value]),
    });
    expect(received).toEqual(values);
    expect(response.headersDistinct.y).toEqual(values);
    expect(readCapture()).toMatchObject({
      requestHeaders: { x: values },
      responseHeaders: { y: values },
    });
  });

  it('truncates both stored bodies without limiting what either peer receives', async () => {
    const payload = Buffer.alloc(2 * 1024 * 1024, 0xff);
    payload.write('original prefix');
    const upstream = await fixture((req, res) => req.pipe(res));
    const server = await proxy(port(upstream), { maxBodyBytes: 31 });
    const { body } = await send(server, { method: 'POST', body: payload });
    expect(body.equals(payload)).toBe(true);
    expect(readCapture()).toMatchObject({
      requestBody: payload.subarray(0, 31),
      requestBodySize: payload.length,
      requestBodyTruncated: true,
      responseBody: payload.subarray(0, 31),
      responseBodySize: payload.length,
      responseBodyTruncated: true,
    });
    expect(
      database
        .prepare('SELECT request_body_truncated, response_body_truncated FROM requests')
        .get(),
    ).toEqual({ request_body_truncated: 1, response_body_truncated: 1 });
  });

  it('keeps both bodies intact when they are exactly at the capture limit', async () => {
    const payload = Buffer.from([0x00, 0x80, 0xff]);
    const upstream = await fixture((req, res) => req.pipe(res));
    const server = await proxy(port(upstream), { maxBodyBytes: payload.length });
    const { body } = await send(server, { method: 'POST', body: payload });
    expect(body).toEqual(payload);
    expect(readCapture()).toMatchObject({
      requestBody: payload,
      requestBodySize: payload.length,
      requestBodyTruncated: false,
      responseBody: payload,
      responseBodySize: payload.length,
      responseBodyTruncated: false,
    });
  });

  it('forwards HEAD and a bare query delimiter without adding a body', async () => {
    let received: IncomingMessage | undefined;
    const upstream = await fixture((req, res) => {
      received = req;
      res.writeHead(200, { 'content-length': '9' }).end();
    });
    const result = await send(await proxy(port(upstream)), { method: 'HEAD', path: '/head?' });
    expect(received?.method).toBe('HEAD');
    expect(received?.url).toBe('/head?');
    expect(result.response.headers['content-length']).toBe('9');
    expect(result.body).toHaveLength(0);
    expect(readCapture()).toMatchObject({
      method: 'HEAD',
      rawQuery: '',
      responseBody: null,
      responseBodySize: 0,
    });
  });

  it('passes an upstream redirect through without following it', async () => {
    const redirected = vi.fn<RequestListener>((_req, res) => res.end());
    const other = await fixture(redirected);
    const location = `http://${host}:${String(port(other))}/different`;
    const upstream = await fixture((_req, res) => res.writeHead(307, { location }).end());
    const { response } = await send(await proxy(port(upstream)));
    expect(response.statusCode).toBe(307);
    expect(response.headers.location).toBe(location);
    expect(redirected).not.toHaveBeenCalled();
    expect(readCapture().responseStatus).toBe(307);
  });

  it.each([undefined, '100-continue', 'unsupported'])(
    'rejects an existing empty hop header before reading the body (Expect: %s)',
    async (expectation) => {
      const called = vi.fn<RequestListener>((_req, res) => res.end());
      const upstream = await fixture(called);
      const server = await proxy(port(upstream));
      const continued = vi.fn();
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(
          {
            host,
            port: port(server),
            method: 'POST',
            headers: {
              'X-Kera-Hop': '',
              'Content-Length': '32',
              ...(expectation ? { Expect: expectation } : {}),
            },
          },
          (res) => {
            void buffer(res).then(() => {
              resolve(res.statusCode);
            }, reject);
          },
        );
        req.on('error', reject).on('continue', continued).flushHeaders();
      });
      expect(status).toBe(508);
      expect(continued).not.toHaveBeenCalled();
      expect(called).not.toHaveBeenCalled();
      expect(repository.listSummaries()).toEqual([]);
    },
  );

  it('handles 100-continue locally and forwards the body without Expect', async () => {
    const payload = Buffer.from([0x00, 0x80, 0xff]);
    let upstreamHeaders: IncomingMessage['headers'] | undefined;
    const upstream = await fixture((req, res) => {
      upstreamHeaders = req.headers;
      req.pipe(res);
    });
    const server = await proxy(port(upstream));
    const body = await new Promise<Buffer>((resolve, reject) => {
      const req = request(
        {
          host,
          port: port(server),
          method: 'POST',
          headers: { Expect: '100-continue', 'Content-Length': String(payload.length) },
        },
        (res) => void buffer(res).then(resolve, reject),
      );
      req
        .on('error', reject)
        .on('continue', () => req.end(payload))
        .flushHeaders();
    });
    expect(body).toEqual(payload);
    expect(upstreamHeaders).toBeDefined();
    expect(upstreamHeaders?.expect).toBeUndefined();
    expect(readCapture().requestBody).toEqual(payload);
  });

  it('rejects unsupported expectations without forwarding or capture', async () => {
    const called = vi.fn<RequestListener>((_req, res) => res.end());
    const upstream = await fixture(called);
    const { response } = await send(await proxy(port(upstream)), {
      headers: ['Expect', 'unsupported'],
    });
    expect(response.statusCode).toBe(417);
    expect(called).not.toHaveBeenCalled();
    expect(repository.listSummaries()).toEqual([]);
  });

  it('returns 502 for connection refusal and records the failure', async () => {
    const upstream = await fixture();
    const targetPort = port(upstream);
    await close(upstream);
    servers.delete(upstream);
    const { response } = await send(await proxy(targetPort), { path: '/refused' });
    expect(response.statusCode).toBe(502);
    expect(readCapture()).toMatchObject({
      path: '/refused',
      responseStatus: null,
      responseHeaders: null,
      responseBody: null,
      responseBodySize: 0,
      errorMessage: 'Upstream connection refused.',
    });
  });

  it('returns 504 and cancels a timed-out upstream connection', async () => {
    const disconnected = vi.fn();
    const upstream = await fixture((_req, res) => res.once('close', disconnected));
    const { response } = await send(await proxy(port(upstream), { upstreamTimeoutMs: 100 }));
    expect(response.statusCode).toBe(504);
    expect(readCapture()).toMatchObject({
      responseStatus: null,
      responseHeaders: null,
      errorMessage: 'Upstream request timed out.',
    });
    await vi.waitFor(() => {
      expect(disconnected).toHaveBeenCalledOnce();
    });
  });

  it('forwards an early response and preserves, but does not replay, a partial upload', async () => {
    const upstreamHandler = vi.fn<RequestListener>((req, res) => {
      req.once('data', () => res.writeHead(413).end('rejected'));
    });
    const upstream = await fixture(upstreamHandler);
    const server = await proxy(port(upstream));
    const prefix = '{"message":"partial upload"}';
    const result = await new Promise<{ status: number | undefined; body: Buffer }>(
      (resolve, reject) => {
        const req = request(
          {
            host,
            port: port(server),
            method: 'POST',
            headers: { 'content-type': 'application/json' },
          },
          (res) => {
            void buffer(res).then((body) => {
              resolve({ status: res.statusCode, body });
            }, reject);
          },
        );
        req.on('error', reject).write(prefix);
      },
    );
    expect(result).toEqual({ status: 413, body: Buffer.from('rejected') });
    const capture = readCapture();
    expect(capture).toMatchObject({
      requestBody: Buffer.from(prefix),
      requestBodySize: Buffer.byteLength(prefix),
      requestBodyTruncated: false,
      responseStatus: 413,
      errorMessage: 'Upstream responded before the request body finished.',
    });
    const config = await loadConfig(
      {
        dataDir,
        listenPort: port(server),
        targetUrl: `http://${host}:${String(port(upstream))}`,
      },
      {},
    );
    const service = new KeraService(repository, config);
    expect(await service.replayRequest(capture.id)).toMatchObject({
      ok: false,
      error: { code: 'INCOMPLETE_BODY' },
    });
    expect(upstreamHandler).toHaveBeenCalledTimes(1);
    expect(service.inspectRequest(capture.id)).toMatchObject({
      request: { requestBody: { format: 'omitted' } },
    });
    expect(service.getRequestCurl(capture.id)).toMatchObject({ bodyOmitted: true });
    expect(service.diffPayloads(capture.id, capture.id)).toMatchObject({
      ok: false,
      error: { code: 'NON_JSON_PAYLOAD', side: 'a' },
    });
    expect(service.listRequests({ search: 'partial upload', searchBody: true })).toEqual([]);
  });

  it('marks an unfinished upload when the upstream deadline expires', async () => {
    const upstream = await fixture();
    const server = await proxy(port(upstream), { upstreamTimeoutMs: 200 });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const upload = request({ host, port: port(server), method: 'POST' }, (response) => {
        response
          .resume()
          .once('end', () => {
            resolve(response.statusCode);
          })
          .once('error', reject);
      });
      upload.once('error', reject).write('observed bytes');
    });
    expect(status).toBe(504);
    expect(readCapture()).toMatchObject({
      requestBody: Buffer.from('observed bytes'),
      requestBodyTruncated: false,
      errorMessage: 'Upstream request timed out. The request upload did not finish.',
    });
  });

  it('closes an already-started response on timeout and preserves the observed partial bytes', async () => {
    const upstream = await fixture((_req, res) => res.writeHead(200).write('prefix'));
    const server = await proxy(port(upstream), { upstreamTimeoutMs: 150 });
    let status: number | undefined;
    let received = '';
    let aborted = false;
    await new Promise<void>((resolve, reject) => {
      request({ host, port: port(server) }, (res) => {
        status = res.statusCode;
        res.on('data', (bytes: Buffer) => {
          received += bytes.toString();
        });
        res.on('error', () => {
          aborted = true;
        });
        res.on('close', resolve);
      })
        .on('error', reject)
        .end();
    });
    expect({ status, received, aborted }).toEqual({
      status: 200,
      received: 'prefix',
      aborted: true,
    });
    await vi.waitFor(() => {
      expect(repository.listSummaries()).toHaveLength(1);
    });
    expect(readCapture()).toMatchObject({
      responseStatus: 200,
      responseBody: Buffer.from('prefix'),
      responseBodySize: 6,
      responseBodyTruncated: false,
      errorMessage: 'Upstream request timed out.',
    });
  });

  it('reports a SQLite failure to stderr and keeps serving upstream responses', async () => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const upstream = await fixture((_req, res) => res.writeHead(202).end('still forwarded'));
    const server = await proxy(port(upstream));
    database.pragma('query_only = ON');
    for (const path of ['/first', '/second']) {
      const { body, response } = await send(server, { path });
      expect(response.statusCode).toBe(202);
      expect(body.toString()).toBe('still forwarded');
    }
    expect(repository.listSummaries()).toEqual([]);

    database.pragma('query_only = OFF');
    const { response } = await send(server, { path: '/recovered' });
    expect(response.statusCode).toBe(202);
    expect(readCapture().path).toBe('/recovered');
    expect(stderr).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Check the SQLite database.'));
    expect(stdout).not.toHaveBeenCalled();
  });

  it('reports bind errors on stderr and gives an actionable EADDRINUSE message', async () => {
    const occupied = await fixture();
    const upstream = await fixture();
    const config = await loadConfig(
      { dataDir, targetUrl: `http://${host}:${String(port(upstream))}` },
      {},
    );
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    await expect(
      startProxyServer({ ...config, listenPort: port(occupied) }, repository),
    ).rejects.toThrow(/EADDRINUSE.*KERA_LISTEN_PORT/);
    await expect(startProxyServer({ ...config, listenPort: -1 }, repository)).rejects.toThrow(
      /Check KERA_LISTEN_HOST, KERA_LISTEN_PORT/,
    );
    expect(stderr).toHaveBeenCalledTimes(2);
    expect(stdout).not.toHaveBeenCalled();
  });

  it('binds to the configured IPv6 loopback address', async () => {
    const upstream = await fixture();
    const config = await loadConfig(
      { dataDir, listenHost: '::1', targetUrl: `http://${host}:${String(port(upstream))}` },
      {},
    );
    const server = await startProxyServer({ ...config, listenPort: 0 }, repository);
    servers.add(server);
    expect(server.address()).toMatchObject({ address: '::1', family: 'IPv6' });
  });

  it('rejects an empty bind address instead of listening on all interfaces', async () => {
    const upstream = await fixture();
    const config = await loadConfig(
      { dataDir, targetUrl: `http://${host}:${String(port(upstream))}` },
      {},
    );
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      startProxyServer({ ...config, listenHost: '', listenPort: 0 }, repository).then((server) => {
        servers.add(server);
      }),
    ).rejects.toThrow(/KERA_LISTEN_HOST/);
    expect(stderr).toHaveBeenCalledOnce();
  });

  it('rejects a self-target when starting the listener', async () => {
    const upstream = await fixture();
    const config = await loadConfig(
      { dataDir, targetUrl: `http://${host}:${String(port(upstream))}` },
      {},
    );
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      startProxyServer({ ...config, listenPort: port(upstream) }, repository),
    ).rejects.toThrow('own listener');
    expect(stderr).toHaveBeenCalledOnce();
  });
});
