import { mkdtempSync, rmSync } from 'node:fs';
import {
  ClientRequest,
  createServer,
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
  type KeraConfig,
} from '../../packages/mcp/src/index.js';
import { ReplayService } from '../../packages/core/src/replay/replay-service.js';
import { requestRecord } from '../fixtures/request-record.js';
import { githubWebhook, stripeWebhook } from '../fixtures/webhooks.js';

let dataDir: string;
let database: ReturnType<typeof openDatabase>;
let repository: RequestRepository;
const servers: Server[] = [];
const loopback = '127.0.0.1';

async function fixture(listener: RequestListener): Promise<number> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, loopback, resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a local TCP address');
  return address.port;
}

async function config(port: number, maxBodyBytes = 1024): Promise<KeraConfig> {
  return await loadConfig(
    { targetUrl: `http://${loopback}:${String(port)}/ignored`, maxBodyBytes, dataDir },
    {},
  );
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-replay-'));
  database = openDatabase(dataDir);
  repository = new RequestRepository(database, 100);
});

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
          server.closeAllConnections();
        }),
    ),
  );
  vi.restoreAllMocks();
  database.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('replay service', () => {
  it('replays exact stored bytes and normalized multi-value headers and records a linked exchange', async () => {
    let received: { request: IncomingMessage; bytes: Buffer } | undefined;
    const port = await fixture((request, response) => {
      void buffer(request).then(
        (bytes) => {
          received = { request, bytes };
          response.writeHead(201, ['Set-Cookie', 'one=1', 'Set-Cookie', 'two=2']).end(bytes);
        },
        () => response.destroy(),
      );
    });
    const body = Buffer.from([0xff, 0x00, 0x80, 0x31]);
    const original = requestRecord({
      method: 'PATCH',
      path: '/hooks/a/../%2e//',
      rawQuery: 'x=%2b&x=+&flag',
      requestHeaders: {
        host: 'old.example',
        'content-length': '999',
        'transfer-encoding': 'chunked',
        connection: 'X-Connection-Only',
        'x-connection-only': 'old',
        'x-kera-hop': '99',
        'x-kera-replay-of': 'spoofed',
        'x-repeat': ['first', 'second'],
        'content-type': 'application/octet-stream',
      },
      requestBody: body,
      requestBodySize: body.length,
    });
    repository.insert(original);

    const service = new KeraService(repository, await config(port));
    const result = await service.replayRequest(original.id);
    expect(result).toMatchObject({ ok: true, responseStatus: 201 });
    if (!result.ok) throw new Error(result.error.message);
    expect(received?.request.method).toBe('PATCH');
    expect(received?.request.url).toBe('/hooks/a/../%2e//?x=%2b&x=+&flag');
    expect(received?.request.headersDistinct).toMatchObject({
      host: [`${loopback}:${String(port)}`],
      'content-length': [String(body.length)],
      'x-repeat': ['first', 'second'],
      'x-kera-hop': ['1'],
      'x-kera-replay-of': [original.id],
    });
    expect(received?.request.headers).not.toHaveProperty('transfer-encoding');
    expect(received?.request.headers).not.toHaveProperty('x-connection-only');
    expect(received?.bytes).toEqual(body);
    expect(repository.getById(result.id)).toMatchObject({
      method: 'PATCH',
      replayedFromId: original.id,
      responseStatus: 201,
      responseHeaders: { 'set-cookie': ['one=1', 'two=2'] },
      requestBody: body,
      responseBody: body,
      durationMs: result.durationMs,
      errorMessage: null,
    });
    expect(result.id).not.toBe(original.id);
    expect(repository.getById(original.id)).toEqual({ ...original, flagged: false });
  });

  it('accepts complete body and header overrides but rejects authority overrides or incomplete captures', async () => {
    let received: { request: IncomingMessage; bytes: Buffer } | undefined;
    const upstream = vi.fn<RequestListener>((request, response) => {
      void buffer(request).then(
        (bytes) => {
          received = { request, bytes };
          response.end('ok');
        },
        () => response.destroy(),
      );
    });
    const port = await fixture(upstream);
    const original = requestRecord({
      requestBody: Buffer.from('prefix'),
      requestBodySize: 12,
      requestBodyTruncated: true,
      requestHeaders: { 'x-edit': ['old'], 'x-preserve': 'original' },
    });
    repository.insert(original);
    const service = new KeraService(repository, await config(port, 32));
    const destinationOverride = { overrideBody: null, targetUrl: 'http://other.example' };
    expect(await service.replayRequest(original.id, destinationOverride)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' },
    });
    expect(await service.replayRequest(original.id)).toMatchObject({
      ok: false,
      error: { code: 'INCOMPLETE_BODY' },
    });
    expect(
      await service.replayRequest(original.id, { overrideBody: 'a'.repeat(33) }),
    ).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_TOO_LARGE' },
    });
    expect(await service.replayRequest('missing')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_NOT_FOUND' },
    });
    repository.insert(requestRecord({ id: 'bad-target', path: 'http://other.example/' }));
    expect(await service.replayRequest('bad-target')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' },
    });
    expect(upstream).not.toHaveBeenCalled();

    const result = await service.replayRequest(original.id, {
      overrideBody: 'replacement 🦊',
      overrideHeaders: {
        'X-Edit': ['new', 'again'],
        Host: 'other.example',
        'Content-Length': '999',
        Connection: 'x-hop-thing',
        'X-Hop-Thing': 'remove',
        'X-Kera-Hop': '32',
      },
    });
    if (!result.ok) throw new Error(result.error.message);
    const body = Buffer.from('replacement 🦊');
    expect(received?.bytes).toEqual(body);
    expect(received?.request.headersDistinct).toMatchObject({
      host: [`${loopback}:${String(port)}`],
      'content-length': [String(body.length)],
      'x-edit': ['new', 'again'],
      'x-preserve': ['original'],
      'x-kera-hop': ['1'],
    });
    expect(received?.request.headers).not.toHaveProperty('x-hop-thing');
    expect(repository.getById(result.id)).toMatchObject({
      replayedFromId: original.id,
      requestBody: body,
      requestBodyTruncated: false,
    });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('warns when removing a signed legacy capture body, and skips unsigned GitHub warnings', async () => {
    const port = await fixture((_request, response) => response.end());
    const service = new KeraService(repository, await config(port));
    const stripeBody = Buffer.from(stripeWebhook.body);
    repository.insert(
      requestRecord({
        id: 'legacy-stripe',
        provider: null,
        requestHeaders: stripeWebhook.headers,
        requestBody: stripeBody,
        requestBodySize: stripeBody.length,
      }),
    );
    const githubBody = Buffer.from(githubWebhook.body);
    repository.insert(
      requestRecord({
        id: 'unsigned-github',
        provider: 'github',
        requestHeaders: { 'x-github-event': 'pull_request' },
        requestBody: githubBody,
        requestBodySize: githubBody.length,
      }),
    );

    const removed = await service.replayRequest('legacy-stripe', { overrideBody: null });
    expect(removed).toMatchObject({
      ok: true,
      warnings: [{ code: 'SIGNATURE_MAY_BE_INVALID' }],
    });
    const unsigned = await service.replayRequest('unsigned-github', { overrideBody: null });
    expect(unsigned).toMatchObject({ ok: true });
    expect(unsigned).not.toHaveProperty('warnings');
  });

  it('times out mid-response and saves the partial exchange', async () => {
    const port = await fixture((_request, response) => {
      response.writeHead(200).write('partial');
    });
    repository.insert(requestRecord());
    const service = new ReplayService(repository, await config(port), 250);
    const result = await service.replayRequest('capture-1');
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'REPLAY_TIMEOUT' },
      responseStatus: 200,
    });
    if (!result.id) throw new Error('Expected the replay attempt to be saved');
    expect(repository.getById(result.id)).toMatchObject({
      replayedFromId: 'capture-1',
      responseStatus: 200,
      responseBody: Buffer.from('partial'),
      errorMessage: 'The replay timed out.',
    });
  });

  it('aborts oversized responses and stores no more than the byte cap', async () => {
    const port = await fixture((_request, response) => {
      response.writeHead(200).end(Buffer.alloc(256, 0xfe));
    });
    repository.insert(requestRecord());
    const service = new ReplayService(repository, await config(port, 32));
    const result = await service.replayRequest('capture-1');
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'RESPONSE_TOO_LARGE' },
      responseStatus: 200,
    });
    if (!result.id) throw new Error('Expected the replay attempt to be saved');
    expect(repository.getById(result.id)).toMatchObject({
      replayedFromId: 'capture-1',
      responseBody: Buffer.alloc(32, 0xfe),
      responseBodyTruncated: true,
    });
  });

  it('closes an unfinished upload after receiving a complete early response', async () => {
    const destroyRequest = vi.spyOn(ClientRequest.prototype, 'destroy');
    const port = await fixture((request, response) => {
      request.once('data', () => {
        request.pause();
        response.writeHead(413, { 'content-length': '0', connection: 'keep-alive' }).end();
      });
    });
    repository.insert(requestRecord());
    const maxBytes = 8 * 1024 * 1024;
    const service = new ReplayService(repository, await config(port, maxBytes));
    const result = await service.replayRequest('capture-1', {
      overrideBody: Buffer.alloc(maxBytes, 0x61),
    });
    expect(result).toMatchObject({ ok: true, responseStatus: 413 });
    expect(destroyRequest).toHaveBeenCalledOnce();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'returns the actual HTTP 500 and never retries %s',
    async (method) => {
      const upstream = vi.fn<RequestListener>((_request, response) =>
        response.writeHead(500).end('failure'),
      );
      const port = await fixture(upstream);
      repository.insert(requestRecord({ method }));
      const service = new KeraService(repository, await config(port));
      const result = await service.replayRequest('capture-1');
      expect(result).toMatchObject({ ok: true, responseStatus: 500 });
      expect(upstream).toHaveBeenCalledTimes(1);
      if (!result.ok) throw new Error(result.error.message);
      expect(repository.getById(result.id)).toMatchObject({
        responseStatus: 500,
        responseBody: Buffer.from('failure'),
      });
    },
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'records a dropped response without retrying %s after the upload',
    async (method) => {
      const upstream = vi.fn<RequestListener>((request, response) => {
        request.resume().once('end', () => response.destroy());
      });
      const port = await fixture(upstream);
      repository.insert(requestRecord({ method }));
      const service = new KeraService(repository, await config(port));
      const result = await service.replayRequest('capture-1', { overrideBody: 'payload' });
      expect(result).toMatchObject({ ok: false, error: { code: 'UPSTREAM_ERROR' } });
      expect(upstream).toHaveBeenCalledOnce();
      if (!result.id) throw new Error('Expected the replay attempt to be saved');
      expect(repository.getById(result.id)).toMatchObject({
        replayedFromId: 'capture-1',
        responseStatus: null,
        errorMessage: 'The upstream replay exchange was interrupted.',
      });
      expect(repository.listSummaries()).toHaveLength(2);
    },
  );

  it.each([301, 302, 303, 307, 308])(
    'blocks a cross-origin %i redirect without connecting to it',
    async (status) => {
      const other = vi.fn<RequestListener>((_request, response) => response.end('unexpected'));
      const otherPort = await fixture(other);
      const port = await fixture((_request, response) => {
        response
          .writeHead(status, { location: `http://${loopback}:${String(otherPort)}/other` })
          .end();
      });
      repository.insert(requestRecord());
      const service = new KeraService(repository, await config(port));
      expect(await service.replayRequest('capture-1')).toMatchObject({
        ok: false,
        error: { code: 'UNSAFE_REDIRECT' },
        responseStatus: status,
      });
      expect(other).not.toHaveBeenCalled();
    },
  );

  it('records a same-origin redirect without following it', async () => {
    const upstream = vi.fn<RequestListener>((_request, response) =>
      response.writeHead(307, { location: '/new' }).end(),
    );
    const port = await fixture(upstream);
    repository.insert(requestRecord());
    const service = new KeraService(repository, await config(port));
    expect(await service.replayRequest('capture-1')).toMatchObject({
      ok: true,
      responseStatus: 307,
    });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    { kind: 'ambiguous', locations: ['/first', '/second'] },
    { kind: 'empty', locations: [''] },
  ])('rejects a $kind redirect location without a second request', async ({ locations }) => {
    const headers = locations.flatMap((location) => ['Location', location]);
    const upstream = vi.fn<RequestListener>((_request, response) =>
      response.writeHead(307, headers).end(),
    );
    const port = await fixture(upstream);
    repository.insert(requestRecord());
    const service = new KeraService(repository, await config(port));
    expect(await service.replayRequest('capture-1')).toMatchObject({
      ok: false,
      error: { code: 'UNSAFE_REDIRECT' },
      responseStatus: 307,
    });
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('preserves repeated response fields within the HTTP header byte limit', async () => {
    const values = Array.from({ length: 2100 }, () => 'v');
    const port = await fixture((_request, response) => {
      response.writeHead(200, { x: values }).end();
    });
    repository.insert(requestRecord());
    const service = new KeraService(repository, await config(port));
    const result = await service.replayRequest('capture-1');
    if (!result.ok) throw new Error(result.error.message);
    expect(repository.getById(result.id)?.responseHeaders?.x).toEqual(values);
  });

  it('rejects a redirect to metadata without contacting that address', async () => {
    const port = await fixture((_request, response) => {
      response.writeHead(307, { location: 'http://169.254.169.254/' }).end();
    });
    repository.insert(requestRecord());
    const service = new KeraService(repository, await config(port));
    expect(await service.replayRequest('capture-1')).toMatchObject({
      ok: false,
      error: { code: 'UNSAFE_REDIRECT' },
      responseStatus: 307,
    });
  });

  it('preserves the configured localhost authority when dialing its pinned address', async () => {
    const upstream = vi.fn<RequestListener>((_request, response) => response.end('ok'));
    const port = await fixture(upstream);
    const options = await config(port);
    repository.insert(requestRecord());
    const service = new KeraService(repository, {
      ...options,
      targetUrl: `http://localhost:${String(port)}`,
    });
    expect(await service.replayRequest('capture-1')).toMatchObject({
      ok: true,
      responseStatus: 200,
    });
    expect(upstream.mock.calls[0]?.[0].headers.host).toBe(`localhost:${String(port)}`);
  });

  it('reports unavailable replay when a service is constructed without local config', async () => {
    const service = new KeraService(repository);
    expect(await service.replayRequest('capture-1')).toMatchObject({
      ok: false,
      error: { code: 'REPLAY_UNAVAILABLE' },
    });
  });

  it('records a replay of a flagged capture as a new, unflagged capture', async () => {
    const port = await fixture((_request, response) => response.writeHead(200).end('ok'));
    const original = requestRecord({ id: 'flagged-original' });
    repository.insert(original);
    repository.setFlagged(original.id, true);

    const service = new KeraService(repository, await config(port));
    const result = await service.replayRequest(original.id);
    if (!result.ok || !result.id) throw new Error('Expected a replay');
    expect(repository.getById(result.id)?.flagged).toBe(false);
    expect(repository.getById(original.id)?.flagged).toBe(true);
  });
});
