import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, RequestRepository, type RequestRecord } from '@kera-internal/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestRecord } from '../../../tests/fixtures/request-record.js';

const executable = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const localhost = '127.0.0.1';
const children = new Set<ReturnType<typeof launch>>();
const servers = new Set<Server>();
let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-cli-test-'));
});

afterEach(async () => {
  for (const { child, closed } of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  children.clear();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
  servers.clear();
  rmSync(dataDir, { recursive: true, force: true });
});

function launch(args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('KERA_')),
  );
  const child = spawn(process.execPath, [executable, ...args], {
    env: { ...env, KERA_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (data: string) => {
    stdout += data;
  });
  child.stderr.setEncoding('utf8').on('data', (data: string) => {
    stderr += data;
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once('error', reject).once('close', (code, signal) => {
        resolve({ code, signal });
      });
    },
  );
  const app = { child, closed, stdout: () => stdout, stderr: () => stderr };
  children.add(app);
  return app;
}

async function run(...args: string[]) {
  const app = launch(args);
  return { ...(await app.closed), stdout: app.stdout(), stderr: app.stderr() };
}

async function serve(listener?: RequestListener) {
  const server = createServer(listener).listen(0, localhost);
  servers.add(server);
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP port');
  return { server, port: address.port, url: `http://${localhost}:${String(address.port)}` };
}

function seed(...records: RequestRecord[]) {
  const database = openDatabase(dataDir);
  try {
    const repository = new RequestRepository(database, 1000);
    for (const record of records) repository.insert(record);
  } finally {
    database.close();
  }
}

describe('built standalone CLI', { timeout: 20_000 }, () => {
  it('lists matching traffic before the limit and inspects bounded, redacted captures', async () => {
    const body = Buffer.from('{"token":"fake-body-secret","kind":"demo"}');
    seed(
      requestRecord({
        id: 'failure',
        provider: 'stripe',
        path: '/webhook/stripe',
        responseStatus: 503,
        requestHeaders: {
          authorization: 'Bearer fake-header-secret',
          'content-type': 'application/json',
        },
        requestBody: body,
        requestBodySize: body.byteLength,
      }),
      requestRecord({ id: 'newer-success', timestamp: Date.now() }),
    );
    const list = await run(
      'requests',
      '--status',
      '5xx',
      '--provider',
      'stripe',
      '--path',
      'webhook',
      '--limit',
      '1',
      '--json',
    );
    expect(list.code).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject([{ id: 'failure', responseStatus: 503 }]);
    expect((await run('requests', '--status', '503')).stdout).toContain('/webhook/stripe');
    expect((await run('requests', '--limit', '0', '--json')).code).toBe(1);

    for (const flags of [[], ['--raw']]) {
      const inspected = await run('inspect', 'failure', ...flags, '--json');
      expect(inspected.code).toBe(0);
      expect(JSON.parse(inspected.stdout)).toMatchObject({
        ok: true,
        request: {
          mode: flags.length ? 'raw' : 'compressed',
          provider: 'stripe',
          durationMs: 12,
          requestHeaders: { authorization: '[REDACTED]' },
        },
      });
      expect(inspected.stdout).not.toContain('fake-header-secret');
      expect(inspected.stdout).not.toContain('fake-body-secret');
    }
    expect((await run('inspect', 'missing', '--json')).code).toBe(1);
  });

  it('replays file bytes and header overrides, reports status/diff and warns about signatures', async () => {
    const received: { body: string; marker: string | undefined }[] = [];
    const upstream = await serve((request, response) => {
      let body = '';
      request.setEncoding('utf8').on('data', (data: string) => {
        body += data;
      });
      request.once('end', () => {
        received.push({ body, marker: request.headersDistinct['x-kera-test']?.[0] });
        response.writeHead(201).end('ok');
      });
    });
    const oldBody = Buffer.from('{"type":"invoice.created","count":1}');
    seed(
      requestRecord({
        responseStatus: 500,
        requestHeaders: { 'content-type': 'application/json', 'stripe-signature': 'fixture' },
        requestBody: oldBody,
        requestBodySize: oldBody.byteLength,
      }),
    );
    const attempted = await run('replay', 'capture-1', '--json');
    expect(attempted.code).toBe(1);
    expect(attempted.stdout).toContain('KERA_TARGET_URL');
    const body = '{ "type": "invoice.created", "count": 2 }\n';
    const file = join(dataDir, 'override.json');
    writeFileSync(file, body);
    const replayed = await run(
      'replay',
      'capture-1',
      '--target',
      upstream.url,
      '--body',
      file,
      '--header',
      'X-Kera-Test: a:b',
      '--json',
    );
    expect(replayed.code).toBe(0);
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      ok: true,
      originalStatus: 500,
      responseStatus: 201,
      warnings: [{ code: 'SIGNATURE_MAY_BE_INVALID' }],
      payloadDiff: { ok: true, changed: [{ path: '/count', before: 1, after: 2 }] },
    });
    expect(received).toEqual([{ body, marker: 'a:b' }]);
    const inline = await run(
      'replay',
      'capture-1',
      '--target',
      String(upstream.port),
      '--body',
      '{"count":3}',
    );
    expect(inline.code).toBe(0);
    expect(inline.stdout).toContain('SIGNATURE_MAY_BE_INVALID');
    expect(received[1]?.body).toBe('{"count":3}');
  });

  it('requires confirmation and clears only the selected age range', async () => {
    seed(requestRecord({ id: 'old' }), requestRecord({ id: 'recent', timestamp: Date.now() }));
    expect((await run('clear')).code).toBe(1);
    const cleared = await run('clear', '--older-than', '60', '--yes', '--json');
    expect(cleared.code).toBe(0);
    expect(JSON.parse(cleared.stdout)).toEqual({ ok: true, deletedCount: 1 });
    expect(JSON.parse((await run('requests', '--json')).stdout)).toMatchObject([{ id: 'recent' }]);
    expect((await run('clear', '--yes')).stdout).toContain('Deleted 1 capture');
  });

  it('forwards live traffic and streams persisted captures in both listen and tui', async () => {
    const upstream = await serve((_request, response) => {
      response.writeHead(202).end('forwarded');
    });
    const reserved = await serve();
    const released = once(reserved.server, 'close');
    reserved.server.close();
    await released;
    servers.delete(reserved.server);

    const listener = launch([
      'listen',
      String(upstream.port),
      '--port',
      String(reserved.port),
      '--json',
    ]);
    await vi.waitFor(
      () => {
        expect(listener.stderr()).toContain('Kera listening');
      },
      {
        timeout: 5_000,
      },
    );
    const viewer = launch(['tui', '--json']);
    await vi.waitFor(
      () => {
        expect(viewer.stderr()).toContain('monitor is ready');
      },
      {
        timeout: 5_000,
      },
    );
    const response = await fetch(`${reserved.url}/test`);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('forwarded');
    await vi.waitFor(
      () => {
        expect(JSON.parse(listener.stdout())).toMatchObject({ path: '/test', responseStatus: 202 });
        expect(viewer.stdout()).toBe(listener.stdout());
      },
      { timeout: 5_000 },
    );
    const listed = await run('requests', '--json');
    expect(JSON.parse(listed.stdout)).toEqual([JSON.parse(listener.stdout())]);
    listener.child.kill('SIGTERM');
    viewer.child.kill('SIGINT');
    const closed = { code: 0, signal: null };
    expect(await listener.closed).toEqual(closed);
    expect(await viewer.closed).toEqual(closed);
    await expect(fetch(`${reserved.url}/test`)).rejects.toThrow();
  });
});
