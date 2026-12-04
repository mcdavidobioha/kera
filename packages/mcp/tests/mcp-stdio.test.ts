import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  CallToolResultSchema,
  InitializeResultSchema,
  JSONRPCMessageSchema,
  ListToolsResultSchema,
  LATEST_PROTOCOL_VERSION,
  isJSONRPCResultResponse,
} from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { requestRecord } from '../../../tests/fixtures/request-record.js';
import {
  additionalWebhooks,
  githubWebhook,
  stripeWebhook,
} from '../../../tests/fixtures/webhooks.js';
import { openDatabase, RequestRepository } from '../src/index.js';
import packageMetadata from '../package.json' with { type: 'json' };

const executable = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const cliExecutable = fileURLToPath(new URL('../../cli/dist/index.js', import.meta.url));
let dataDir: string;
const servers = new Set<Server>();
const children = new Set<ReturnType<typeof launch>>();
const host = '127.0.0.1';
const fixtureSecret = 'fixture-token-should-not-appear';
const zId = z.object({ id: z.string() });
const zList = z.array(zId);

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-stdio-data-'));
});

afterEach(async () => {
  for (const { child, closed } of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  children.clear();
  for (const server of servers) {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });
  }
  servers.clear();
  rmSync(dataDir, { recursive: true, force: true });
});

async function listen(
  listener: RequestListener = (_request, response) => response.end(),
): Promise<Server> {
  const server = createServer(listener);
  servers.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, host, resolve);
  });
  return server;
}

function port(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP server');
  return address.port;
}

async function unusedPort(): Promise<number> {
  const server = await listen();
  const value = port(server);
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  servers.delete(server);
  return value;
}

function url(port: number): string {
  return `http://${host}:${String(port)}`;
}

async function connectToPort(port: number): Promise<void> {
  const socket = connect(port, host);
  try {
    await once(socket, 'connect');
  } finally {
    socket.destroy();
  }
}

function launch(args: string[], settings: NodeJS.ProcessEnv = {}, entry = executable) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('KERA_')),
  );
  const child = spawn(process.execPath, [entry, ...args], { env: { ...env, ...settings } });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once('error', reject).once('close', (code, signal) => {
        resolve({ code, signal });
      });
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  let requestId = 0;
  function messages() {
    const lines = stdout.split('\n');
    lines.pop();
    return lines.map((line) => JSONRPCMessageSchema.parse(JSON.parse(line)));
  }
  async function rpc(method: string, params?: Record<string, unknown>) {
    const id = ++requestId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return await vi.waitFor(
      () => {
        const response = messages().find((message) => 'id' in message && message.id === id);
        if (!response) throw new Error(`No response for ${method}. Server stderr: ${stderr}`);
        if (!isJSONRPCResultResponse(response))
          throw new Error(`Unexpected JSON-RPC error for ${method}`);
        return response.result;
      },
      // Each fresh subprocess loads the bundled server and its native SQLite dependency.
      { timeout: method === 'initialize' ? 30_000 : 5000 },
    );
  }
  async function initialize() {
    const result = InitializeResultSchema.parse(
      await rpc('initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'kera-test', version: '1.0.0' },
      }),
    );
    expect(result.serverInfo.name).toBe('kera');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  }
  async function call(name: string, args?: Record<string, unknown>) {
    const result = CallToolResultSchema.parse(await rpc('tools/call', { name, arguments: args }));
    const text = JSON.stringify(result.structuredContent);
    expect(result.content).toEqual([{ type: 'text', text }]);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64 * 1024);
    return result;
  }
  const instance = {
    child,
    closed,
    initialize,
    rpc,
    call,
    messages,
    stdout: () => stdout,
    stderr: () => stderr,
  };
  children.add(instance);
  return instance;
}

function cloudflaredFixture(ignoresSigterm: boolean): NodeJS.ProcessEnv {
  const script = join(dataDir, 'cloudflared.mjs');
  writeFileSync(
    script,
    `
import { writeFileSync } from 'node:fs';

const parentPid = process.ppid;
const keepAlive = setInterval(() => {
  if (process.ppid !== parentPid) clearInterval(keepAlive);
}, 100);
process.on('SIGTERM', () => {
  process.stderr.write('fixture tunnel received SIGTERM\\n');
  if (process.env.KERA_FIXTURE_IGNORE_SIGTERM !== 'true') clearInterval(keepAlive);
});

const origin = process.argv[process.argv.indexOf('--url') + 1];
writeFileSync(process.env.KERA_FIXTURE_PID, String(process.pid));
const response = await fetch(new URL('/from-edge', origin));
if (!response.ok) throw new Error('Could not reach the loopback proxy');
await response.text();
process.stdout.write('fixture tunnel stdout\\n');
process.stderr.write('INF | https://fixture-webhooks.trycloudflare.com |\\n');
process.stdout.write('INF Registered tunnel connection connIndex=0\\n');
`,
  );
  writeFileSync(
    join(dataDir, 'cloudflared'),
    '#!/bin/sh\nexec "$KERA_FIXTURE_NODE" "$KERA_FIXTURE_SCRIPT" "$@"\n',
    { mode: 0o700 },
  );
  return {
    PATH: dataDir,
    KERA_FIXTURE_NODE: process.execPath,
    KERA_FIXTURE_SCRIPT: script,
    KERA_FIXTURE_PID: join(dataDir, 'cloudflared.pid'),
    KERA_FIXTURE_IGNORE_SIGTERM: String(ignoresSigterm),
  };
}

describe('built MCP stdio entrypoint', { timeout: 45_000 }, () => {
  it.each(['--version', '-v'])('prints the exact MCP package version with %s', async (flag) => {
    const app = launch([flag], { KERA_DATA_DIR: dataDir });
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.stdout()).toBe(`${packageMetadata.version}\n`);
    expect(app.stderr()).toBe('');
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it('captures through the proxy, advertises its tools, and emits only JSON-RPC on stdout', async () => {
    const upstreamRequests: {
      body: string;
      authorization: string | undefined;
      replayOf: string | undefined;
      exampleHeaders: string[] | undefined;
    }[] = [];
    const upstreamBody = JSON.stringify({ ok: true, token: fixtureSecret });
    const gzippedResponse = gzipSync(upstreamBody);
    const upstream = await listen((request, response) => {
      void buffer(request).then(
        (bytes) => {
          upstreamRequests.push({
            body: bytes.toString(),
            authorization: request.headers.authorization,
            replayOf: request.headersDistinct['x-kera-replay-of']?.[0],
            exampleHeaders: request.headersDistinct['x-example'],
          });
          response
            .writeHead(201, [
              'Content-Type',
              'application/json',
              'Content-Encoding',
              'gzip',
              'Set-Cookie',
              'one=fake',
              'Set-Cookie',
              'two=fake',
            ])
            .end(gzippedResponse);
        },
        () => response.destroy(),
      );
    });
    const listenPort = await unusedPort();
    const app = launch(
      [
        '--target',
        url(port(upstream)),
        '--port',
        String(listenPort),
        '--host',
        host,
        '--data-dir',
        dataDir,
        '--max-requests=20',
        '--max-body-bytes',
        '2048',
        '--log-level',
        'debug',
      ],
      { KERA_TARGET_URL: 'invalid-if-env-wins', KERA_LISTEN_PORT: '0' },
    );
    await app.initialize();
    const advertised = ListToolsResultSchema.parse(await app.rpc('tools/list'));
    expect(advertised.tools.map(({ name }) => name).sort()).toEqual([
      'clear_traffic',
      'delete_request',
      'diff_payloads',
      'export_request',
      'get_status',
      'get_tunnel_url',
      'inspect_request',
      'list_requests',
      'replay_request',
      'stop_server',
    ]);
    for (const { name, annotations } of advertised.tools) {
      expect(
        Object.fromEntries(
          ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].map((hint) => [
            hint,
            typeof (annotations as Record<string, unknown> | undefined)?.[hint],
          ]),
        ),
        name,
      ).toEqual({
        readOnlyHint: 'boolean',
        destructiveHint: 'boolean',
        idempotentHint: 'boolean',
        openWorldHint: 'boolean',
      });
    }
    expect(
      Object.fromEntries(
        advertised.tools.map(({ name, inputSchema }) => [
          name,
          {
            parameters: Object.keys(inputSchema.properties ?? {}),
            required: inputSchema.required ?? [],
          },
        ]),
      ),
    ).toEqual({
      list_requests: {
        parameters: [
          'limit',
          'status',
          'provider',
          'path_contains',
          'method',
          'since_minutes',
          'failed',
          'search',
          'search_body',
        ],
        required: [],
      },
      export_request: { parameters: ['id'], required: ['id'] },
      delete_request: { parameters: ['id', 'confirm'], required: ['id'] },
      inspect_request: { parameters: ['id', 'raw'], required: ['id'] },
      replay_request: { parameters: ['id', 'override_body', 'override_headers'], required: ['id'] },
      diff_payloads: { parameters: ['id_a', 'id_b'], required: ['id_a', 'id_b'] },
      clear_traffic: { parameters: ['older_than_minutes', 'confirm'], required: [] },
      get_tunnel_url: { parameters: [], required: [] },
      get_status: { parameters: [], required: [] },
      stop_server: { parameters: ['port', 'pid', 'include_self', 'confirm'], required: [] },
    });
    const disabledTunnel = await app.call('get_tunnel_url');
    expect(disabledTunnel).toMatchObject({
      isError: false,
      structuredContent: { ok: true, enabled: false },
    });
    expect(disabledTunnel.structuredContent?.message).toContain('--tunnel or KERA_TUNNEL=true');

    const original = JSON.stringify({ nested: { value: 1 }, token: fixtureSecret });
    const response = await fetch(`${url(listenPort)}/hook?token=${fixtureSecret}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fixtureSecret}`, 'content-type': 'application/json' },
      body: original,
    });
    expect(response.status).toBe(201);
    expect(await response.text()).toBe(upstreamBody);
    const listed = await app.call('list_requests', {
      status: 201,
      path_contains: '/hook',
      limit: 1,
    });
    const listItem = listed.structuredContent?.requests;
    expect(listItem).toMatchObject([{ method: 'POST', path: '/hook', responseStatus: 201 }]);
    const list = zList.parse(listItem);
    const id = list[0]?.id;
    if (!id) throw new Error('Expected to discover the capture ID');
    const inspection = await app.call('inspect_request', { id, raw: true });
    expect(inspection.structuredContent).toMatchObject({
      ok: true,
      request: {
        requestHeaders: { authorization: '[REDACTED]' },
        responseHeaders: { 'content-encoding': 'gzip', 'set-cookie': ['[REDACTED]', '[REDACTED]'] },
        responseBody: { format: 'text', value: '{"ok":true,"token":"[REDACTED]"}' },
        rawQuery: 'token=%5BREDACTED%5D',
      },
    });
    const policyOverride = await app.call('inspect_request', {
      id,
      raw: true,
      redactionPolicy: 'allow-unredacted-raw',
    });
    expect(policyOverride).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'INVALID_ARGUMENTS' } },
    });
    const missing = await app.call('inspect_request', { id: 'not-found' });
    expect(missing).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'REQUEST_NOT_FOUND' } },
    });
    const invalidCalls: [string, Record<string, unknown>][] = [
      ['list_requests', { limit: 0, [fixtureSecret]: fixtureSecret }],
      ['replay_request', { id, override_body: { fixture: fixtureSecret } }],
      ['diff_payloads', { id_a: id }],
      ['clear_traffic', { confirm: 'true', older_than_minutes: 1 }],
      ['delete_request', {}],
      ['delete_request', { id, confirm: 'true' }],
      ['export_request', {}],
      ['list_requests', { method: 5 }],
      ['get_tunnel_url', { enable: true }],
    ];
    for (const invalid of await Promise.all(
      invalidCalls.map(([name, args]) => app.call(name, args)),
    )) {
      expect(invalid).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: 'INVALID_ARGUMENTS',
            message: 'Check the tool schema for required fields, types, and limits.',
          },
        },
      });
    }
    expect(await app.call(fixtureSecret)).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'UNKNOWN_TOOL' } },
    });

    const override = JSON.stringify({ nested: { value: 2 }, token: 'different-fixture-token' });
    const replay = await app.call('replay_request', {
      id,
      override_body: override,
      override_headers: { 'X-Example': ['a', 'b'] },
    });
    expect(replay.structuredContent).toMatchObject({ ok: true, responseStatus: 201 });
    expect(replay.structuredContent).not.toHaveProperty('warnings');
    const replayId = zId.parse(replay.structuredContent).id;
    expect(upstreamRequests).toEqual([
      {
        body: original,
        authorization: `Bearer ${fixtureSecret}`,
        replayOf: undefined,
        exampleHeaders: undefined,
      },
      {
        body: override,
        authorization: `Bearer ${fixtureSecret}`,
        replayOf: id,
        exampleHeaders: ['a', 'b'],
      },
    ]);
    const diff = await app.call('diff_payloads', { id_a: id, id_b: replayId });
    expect(diff.structuredContent).toMatchObject({
      ok: true,
      changed: [
        { path: '/nested/value', before: 1, after: 2 },
        { path: '/token', before: '[REDACTED]', after: '[REDACTED]' },
      ],
    });
    const exported = await app.call('export_request', { id });
    expect(exported.structuredContent).toMatchObject({ ok: true, bodyOmitted: false });
    expect(JSON.stringify(exported.structuredContent)).not.toContain(fixtureSecret);
    expect(
      (await app.call('list_requests', { method: 'post', since_minutes: 60 })).structuredContent,
    ).toMatchObject({ requests: [{ id: replayId }, { id }] });
    expect((await app.call('list_requests', { method: 'DELETE' })).structuredContent).toMatchObject(
      { requests: [] },
    );
    expect((await app.call('list_requests', { search: id })).structuredContent).toMatchObject({
      requests: [{ id }],
    });
    expect((await app.call('delete_request', { id: 'not-found' })).structuredContent).toMatchObject(
      { ok: false, error: { code: 'REQUEST_NOT_FOUND' } },
    );
    expect((await app.call('delete_request', { id: replayId })).structuredContent).toMatchObject({
      deleted: false,
      confirmationRequired: true,
      capture: { id: replayId, method: 'POST' },
    });
    expect((await app.call('list_requests')).structuredContent).toMatchObject({
      requests: [{ id: replayId }, { id }],
    });
    expect(
      (await app.call('delete_request', { id: replayId, confirm: true })).structuredContent,
    ).toEqual({ ok: true, id: replayId, deleted: true });
    expect(
      (await app.call('delete_request', { id: replayId, confirm: true })).structuredContent,
    ).toMatchObject({ ok: false, error: { code: 'REQUEST_NOT_FOUND' } });
    expect((await app.call('clear_traffic')).structuredContent).toMatchObject({
      scope: { type: 'all' },
      confirmationRequired: true,
      deletedCount: 0,
    });
    expect(
      (await app.call('clear_traffic', { older_than_minutes: 60 })).structuredContent,
    ).toMatchObject({
      scope: { type: 'older_than', minutes: 60 },
      confirmationRequired: true,
      deletedCount: 0,
    });
    expect(
      (await app.call('clear_traffic', { older_than_minutes: 60, confirm: true }))
        .structuredContent,
    ).toMatchObject({
      scope: { type: 'older_than', minutes: 60 },
      confirmationRequired: false,
      deletedCount: 0,
    });
    expect((await app.call('clear_traffic', { confirm: true })).structuredContent).toMatchObject({
      scope: { type: 'all' },
      confirmationRequired: false,
      deletedCount: 1,
    });
    expect((await app.call('list_requests')).structuredContent).toEqual({
      ok: true,
      requests: [],
      truncated: false,
    });

    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.stdout().endsWith('\n')).toBe(true);
    expect(app.messages()).toHaveLength(33);
    expect(app.stdout()).not.toContain(fixtureSecret);
    expect(app.stdout()).not.toContain('different-fixture-token');
    expect(app.stderr()).toBe('Kera MCP server is ready.\n');
  });

  it('lists shared instances and stops a background CLI listener only after confirmation', async () => {
    const upstream = await listen();
    const mcpPort = await unusedPort();
    const cliPort = await unusedPort();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(mcpPort),
      '--data-dir',
      dataDir,
    ]);
    const background = launch(
      ['listen', url(port(upstream)), '--port', String(cliPort), '--json'],
      { KERA_DATA_DIR: dataDir },
      cliExecutable,
    );
    await app.initialize();
    await vi.waitFor(
      () => {
        expect(background.stderr()).toContain('Kera listening on');
      },
      { timeout: 5000 },
    );
    const status = (await app.call('get_status')).structuredContent;
    const instances = z
      .object({
        instances: z.array(z.looseObject({ pid: z.number() })),
      })
      .parse(status).instances;
    expect(instances).toHaveLength(2);
    expect(instances.find(({ pid }) => pid === app.child.pid)).toMatchObject({
      mode: 'mcp',
      proxyUrl: url(mcpPort),
    });
    expect(instances.find(({ pid }) => pid === background.child.pid)).toMatchObject({
      mode: 'listen',
      proxyUrl: url(cliPort),
    });
    const preview = await app.call('stop_server');
    expect(preview.structuredContent).toMatchObject({
      ok: true,
      confirmationRequired: true,
      instances: [{ pid: background.child.pid }],
    });
    await expect(connectToPort(cliPort)).resolves.toBeUndefined();
    const confirmed = await app.call('stop_server', { port: cliPort, confirm: true });
    expect(confirmed.structuredContent).toMatchObject({
      ok: true,
      confirmationRequired: false,
      results: [{ pid: background.child.pid, state: 'stopped' }],
      selfShutdownScheduled: false,
    });
    expect(await background.closed).toEqual({ code: 0, signal: null });
    await expect(connectToPort(cliPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(
      (await app.call('stop_server', { port: mcpPort, confirm: true })).structuredContent,
    ).toMatchObject({
      ok: true,
      results: [],
      selfShutdownScheduled: false,
    });
    await expect(connectToPort(mcpPort)).resolves.toBeUndefined();
    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.stdout().endsWith('\n')).toBe(true);
    expect(app.messages()).toHaveLength(5);
    expect(readdirSync(join(dataDir, 'instances'))).toEqual([]);
  });

  it('delivers the confirmed self-stop reply before closing the MCP transport', async () => {
    const upstream = await listen();
    const listenPort = await unusedPort();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(listenPort),
      '--data-dir',
      dataDir,
    ]);
    await app.initialize();
    const preview = await app.call('stop_server', { port: listenPort, include_self: true });
    expect(preview.structuredContent).toMatchObject({
      confirmationRequired: true,
      instances: [{ pid: app.child.pid, mode: 'mcp' }],
    });
    expect(
      (
        await app.call('stop_server', {
          port: listenPort,
          include_self: true,
          confirm: true,
        })
      ).structuredContent,
    ).toMatchObject({
      ok: true,
      selfShutdownScheduled: true,
      results: [],
    });
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.stdout().endsWith('\n')).toBe(true);
    expect(app.messages()).toHaveLength(3);
    await expect(connectToPort(listenPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it.skipIf(process.platform === 'win32').each([
    ['SIGINT', false],
    ['SIGTERM', false],
    ['stdin EOF', false],
    ['SIGTERM', true],
  ] as const)(
    'keeps tunnel diagnostics off stdout and reaps cloudflared on %s (child ignores SIGTERM: %s)',
    async (shutdown, ignoresSigterm) => {
      const upstream = await listen();
      const listenPort = await unusedPort();
      const app = launch([], {
        ...cloudflaredFixture(ignoresSigterm),
        KERA_TARGET_URL: `${url(port(upstream))}?token=${fixtureSecret}`,
        KERA_LISTEN_PORT: String(listenPort),
        KERA_DATA_DIR: dataDir,
        KERA_TUNNEL: 'true',
      });
      await vi.waitFor(
        () => {
          expect(app.stderr()).toContain('Registered tunnel connection');
          expect(app.stderr()).toContain(
            'cloudflared: INF | https://fixture-webhooks.trycloudflare.com',
          );
        },
        { timeout: 10_000 },
      );
      expect(app.stdout()).toBe('');
      expect(app.stderr()).toContain('cloudflared: fixture tunnel stdout');
      const pid = Number(readFileSync(join(dataDir, 'cloudflared.pid'), 'utf8'));
      expect(process.kill(pid, 0)).toBe(true);

      await app.initialize();
      expect((await app.call('get_tunnel_url')).structuredContent).toEqual({
        ok: true,
        enabled: true,
        url: 'https://fixture-webhooks.trycloudflare.com',
        provider: 'cloudflared',
        targetUrl: `${url(port(upstream))}?token=%5BREDACTED%5D`,
      });
      expect((await app.call('list_requests')).structuredContent?.requests).toMatchObject([
        { path: '/from-edge', responseStatus: 200 },
      ]);
      if (shutdown === 'stdin EOF') app.child.stdin.end();
      else app.child.kill(shutdown);
      expect(await app.closed).toEqual({ code: 0, signal: null });
      expect(app.stderr()).toContain('cloudflared: fixture tunnel received SIGTERM');
      expect(app.stderr()).not.toContain(fixtureSecret);
      expect(() => process.kill(pid, 0)).toThrow('ESRCH');
      expect(app.stdout().endsWith('\n')).toBe(true);
      expect(app.messages()).toHaveLength(3);
      await expect(connectToPort(listenPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    },
  );

  it('keeps local capture available when the explicit cloudflared executable is missing', async () => {
    const upstream = await listen();
    const listenPort = await unusedPort();
    const app = launch(
      [
        '--target',
        url(port(upstream)),
        '--port',
        String(listenPort),
        '--data-dir',
        dataDir,
        '--tunnel',
      ],
      { KERA_CLOUDFLARED_PATH: join(dataDir, 'missing-cloudflared') },
    );
    await app.initialize();
    await vi.waitFor(() => {
      expect(app.stderr()).toContain('Set KERA_CLOUDFLARED_PATH to an executable file');
    });
    const tunnel = (await app.call('get_tunnel_url')).structuredContent;
    expect(tunnel?.enabled).toBe(false);
    expect(tunnel?.message).toContain('Set KERA_CLOUDFLARED_PATH to an executable file');
    expect((await fetch(`${url(listenPort)}/local-only`)).status).toBe(200);
    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.stdout().endsWith('\n')).toBe(true);
    expect(app.messages()).toHaveLength(2);
  });

  it('persists Stripe and GitHub metadata, filters by provider, and warns on modified signed replays', async () => {
    const upstream = await listen((request, response) => {
      void buffer(request).then(
        (bytes) => {
          const changedGithub =
            request.url === '/github' && bytes.toString() !== githubWebhook.body;
          response.writeHead(changedGithub ? 401 : 200).end();
        },
        () => response.destroy(),
      );
    });
    const listenPort = await unusedPort();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(listenPort),
      '--data-dir',
      dataDir,
      '--max-body-bytes',
      '512',
    ]);
    await app.initialize();

    const fixtures = [
      ['stripe', stripeWebhook],
      ['github', githubWebhook],
    ] as const;
    for (const [provider, { headers, body }] of fixtures) {
      const response = await fetch(`${url(listenPort)}/${provider}`, {
        method: 'POST',
        headers,
        body,
      });
      expect(response.status).toBe(200);
      await response.text();
    }

    const captures = [];
    for (const [provider, webhook] of fixtures) {
      const listed = await app.call('list_requests', { provider });
      expect(listed.structuredContent?.requests).toMatchObject([
        { path: `/${provider}`, provider, eventType: webhook.eventType, responseStatus: 200 },
      ]);
      const [item] = zList.parse(listed.structuredContent?.requests);
      if (!item) throw new Error(`Expected a ${provider} capture`);
      captures.push({ ...item, provider, webhook });
    }

    for (const { id, provider, webhook } of captures) {
      const signatureHeader = provider === 'stripe' ? 'stripe-signature' : 'x-hub-signature-256';
      const inspected = await app.call('inspect_request', { id, raw: true });
      expect(inspected.structuredContent).toMatchObject({
        request: {
          provider,
          eventType: webhook.eventType,
          requestHeaders: { [signatureHeader]: '[REDACTED]' },
        },
      });
      const same = await app.call('replay_request', { id, override_body: webhook.body });
      expect(same.structuredContent).toMatchObject({ ok: true, responseStatus: 200 });
      expect(same.structuredContent).not.toHaveProperty('warnings');

      const override =
        provider === 'stripe'
          ? webhook.body.replace('invoice.payment_failed', 'invoice.payment_action')
          : webhook.body.replace('opened', 'edited');
      const modified = await app.call('replay_request', { id, override_body: override });
      expect(modified.structuredContent).toMatchObject({
        ok: true,
        responseStatus: provider === 'stripe' ? 200 : 401,
        warnings: [
          {
            code: 'SIGNATURE_MAY_BE_INVALID',
            message:
              'Kera did not re-sign the modified webhook body. Upstream signature verification may fail.',
          },
        ],
      });
      const replayed = await app.call('inspect_request', {
        id: zId.parse(modified.structuredContent).id,
      });
      expect(replayed.structuredContent).toMatchObject({
        request: {
          replayedFromId: id,
          provider,
          eventType: provider === 'stripe' ? 'invoice.payment_action' : 'pull_request.edited',
        },
      });
    }

    const incompleteBodies = [
      ['malformed', '{"type":"invoice.payment_failed"'],
      ['truncated', stripeWebhook.body.padEnd(513)],
    ] as const;
    for (const [path, body] of incompleteBodies) {
      const response = await fetch(`${url(listenPort)}/${path}`, {
        method: 'POST',
        headers: stripeWebhook.headers,
        body,
      });
      expect(response.status).toBe(200);
      await response.text();
      const listed = await app.call('list_requests', {
        provider: 'stripe',
        path_contains: `/${path}`,
      });
      expect(listed.structuredContent?.requests).toMatchObject([
        { path: `/${path}`, provider: 'stripe', eventType: null },
      ]);
      if (path === 'truncated') {
        const [truncated] = zList.parse(listed.structuredContent?.requests);
        if (!truncated) throw new Error('Expected a truncated Stripe capture');
        const { id } = truncated;
        expect((await app.call('replay_request', { id })).structuredContent).toMatchObject({
          ok: false,
          error: { code: 'INCOMPLETE_BODY' },
        });
        // The retained prefix can look like complete JSON, but it is not the signed body.
        const replacement = await app.call('replay_request', {
          id,
          override_body: body.slice(0, 512),
        });
        expect(replacement.structuredContent).toMatchObject({
          ok: true,
          warnings: [{ code: 'SIGNATURE_MAY_BE_INVALID' }],
        });
      }
    }

    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.stdout()).not.toContain('synthetic-stripe-signature');
    expect(app.stdout()).not.toContain('synthetic-github-signature');
    const database = openDatabase(dataDir);
    try {
      const repository = new RequestRepository(database, 100);
      for (const { id, webhook } of captures) {
        expect(repository.getById(id)?.requestBody).toEqual(Buffer.from(webhook.body));
      }
    } finally {
      database.close();
    }
  });

  it('filters additional providers, masks their signatures, and warns only when their bodies change', async () => {
    const upstream = await listen((request, response) => {
      request.resume().once('end', () => response.end());
    });
    const listenPort = await unusedPort();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(listenPort),
      '--data-dir',
      dataDir,
    ]);
    await app.initialize();
    for (const { provider, headers, body, eventType, signatureHeader } of additionalWebhooks) {
      const response = await fetch(`${url(listenPort)}/${provider}`, {
        method: 'POST',
        headers,
        body,
      });
      await response.text();
      expect(response.status).toBe(200);
      const listed = await app.call('list_requests', { provider });
      expect(listed.structuredContent?.requests).toMatchObject([
        { path: `/${provider}`, provider, eventType },
      ]);
      const [item] = zList.parse(listed.structuredContent?.requests);
      if (!item) throw new Error(`Expected a ${provider} capture`);
      const inspected = await app.call('inspect_request', { id: item.id });
      expect(inspected.structuredContent).toMatchObject({
        request: { requestHeaders: { [signatureHeader]: '[REDACTED]' } },
      });
      const unchanged = await app.call('replay_request', { id: item.id, override_body: body });
      expect(unchanged.structuredContent).toMatchObject({ ok: true, responseStatus: 200 });
      expect(unchanged.structuredContent).not.toHaveProperty('warnings');
      const replayed = await app.call('replay_request', { id: item.id, override_body: null });
      expect(replayed.structuredContent).toMatchObject({
        ok: true,
        warnings: [{ code: 'SIGNATURE_MAY_BE_INVALID' }],
      });
    }
    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'closes the HTTP port and SQLite on %s',
    async (signal) => {
      const upstream = await listen();
      const listenPort = await unusedPort();
      const app = launch([], {
        KERA_TARGET_URL: url(port(upstream)),
        KERA_LISTEN_PORT: String(listenPort),
        KERA_LISTEN_HOST: host,
        KERA_DATA_DIR: dataDir,
        KERA_MAX_STORED_REQUESTS: '5',
        KERA_MAX_BODY_BYTES: '8',
        KERA_REDACTION_POLICY: 'redact',
        KERA_LOG_LEVEL: 'error',
      });
      await app.initialize();
      const response = await fetch(`${url(listenPort)}/signal`);
      await response.text();
      app.child.kill(signal);
      expect(await app.closed).toEqual({ code: 0, signal: null });
      expect(app.messages()).toHaveLength(1);
      expect(app.stderr()).toBe('');
      const database = openDatabase(dataDir);
      try {
        expect(new RequestRepository(database, 10).listSummaries()).toMatchObject([
          { path: '/signal', responseStatus: 200 },
        ]);
      } finally {
        database.close();
      }
      await expect(connectToPort(listenPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    },
  );

  it('exits on SIGTERM even if the client stops reading queued replies', async () => {
    const body = Buffer.alloc(20 * 1024, 0x61);
    const database = openDatabase(dataDir);
    try {
      new RequestRepository(database, 100).insert(
        requestRecord({
          requestBody: body,
          requestBodySize: body.length,
          responseBody: body,
          responseBodySize: body.length,
        }),
      );
    } finally {
      database.close();
    }
    const upstream = await listen();
    const listenPort = await unusedPort();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(listenPort),
      '--data-dir',
      dataDir,
    ]);
    await app.initialize();
    expect(
      (await app.call('inspect_request', { id: 'capture-1', raw: true })).structuredContent,
    ).toMatchObject({
      ok: true,
      request: {
        mode: 'raw',
        truncations: [
          { field: 'requestBody', truncated: true },
          { field: 'responseBody', truncated: true },
        ],
      },
    });
    app.child.stdout.pause();
    try {
      const firstReply = once(app.child.stdout, 'readable', { signal: AbortSignal.timeout(4000) });
      const requests = Array.from({ length: 8 }, (_, index) =>
        JSON.stringify({
          jsonrpc: '2.0',
          id: index + 3,
          method: 'tools/call',
          params: { name: 'inspect_request', arguments: { id: 'capture-1', raw: true } },
        }),
      );
      app.child.stdin.write(`${requests.join('\n')}\n`);
      await firstReply;
      app.child.stdout.pause();
      const exited = once(app.child, 'exit', { signal: AbortSignal.timeout(4000) });
      app.child.kill('SIGTERM');
      expect(await exited).toEqual([0, null]);
    } finally {
      app.child.stdout.resume();
    }
    expect(await app.closed).toEqual({ code: 0, signal: null });
    await expect(connectToPort(listenPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    const reopened = openDatabase(dataDir);
    try {
      expect(new RequestRepository(reopened, 100).listSummaries()).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  it('persists a replay already in progress when the MCP process receives SIGTERM', async () => {
    let upstreamResponse: ServerResponse | undefined;
    const upstream = await listen((_request, response) => {
      upstreamResponse = response;
    });
    const database = openDatabase(dataDir);
    try {
      new RequestRepository(database, 100).insert(requestRecord({ id: 'before-shutdown' }));
    } finally {
      database.close();
    }

    const listenPort = await unusedPort();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(listenPort),
      '--data-dir',
      dataDir,
    ]);
    await app.initialize();
    app.child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'replay_request', arguments: { id: 'before-shutdown' } },
      })}\n`,
    );
    const response = await vi.waitFor(() => {
      if (!upstreamResponse) throw new Error('The local fixture has not received the replay');
      return upstreamResponse;
    });
    app.child.kill('SIGTERM');
    await vi.waitFor(async () => {
      await expect(connectToPort(listenPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    });
    response.writeHead(201).end('completed during shutdown');
    expect(await app.closed).toEqual({ code: 0, signal: null });
    expect(app.messages()).toHaveLength(1);
    const reopened = openDatabase(dataDir);
    try {
      expect(new RequestRepository(reopened, 100).listSummaries()[0]).toMatchObject({
        replayedFromId: 'before-shutdown',
        responseStatus: 201,
      });
    } finally {
      reopened.close();
    }
  });

  it('bounds list output when captures have long paths', async () => {
    const database = openDatabase(dataDir);
    const path = `/${'x'.repeat(2000)}`;
    try {
      const repository = new RequestRepository(database, 100);
      for (let index = 0; index < 20; index++)
        repository.insert(requestRecord({ id: `row-${String(index)}`, path }));
    } finally {
      database.close();
    }
    const upstream = await listen();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(await unusedPort()),
      '--data-dir',
      dataDir,
    ]);
    await app.initialize();
    const result = await app.call('list_requests');
    expect(result.structuredContent).toMatchObject({ ok: true, truncated: true });
    const requests = zList.parse(result.structuredContent?.requests);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.length).toBeLessThan(20);
    expect(Buffer.byteLength(JSON.stringify(result.structuredContent))).toBeLessThan(25 * 1024);
    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
  });

  it('lists captures flagged in the dashboard first and keeps them under the output budget', async () => {
    const database = openDatabase(dataDir);
    const path = `/${'x'.repeat(2000)}`;
    try {
      const repository = new RequestRepository(database, 100);
      for (let index = 0; index < 20; index++) {
        repository.insert(requestRecord({ id: `row-${String(index)}`, timestamp: index, path }));
      }
      repository.setFlagged('row-0', true);
    } finally {
      database.close();
    }
    const upstream = await listen();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(await unusedPort()),
      '--data-dir',
      dataDir,
    ]);
    await app.initialize();
    const result = await app.call('list_requests');
    expect(result.structuredContent).toMatchObject({ ok: true, truncated: true });
    const requests = z
      .array(z.object({ id: z.string(), flagged: z.boolean() }))
      .parse(result.structuredContent?.requests);
    expect(requests[0]).toMatchObject({ id: 'row-0', flagged: true });
    expect(requests.length).toBeLessThan(20);
    expect(requests.slice(1).every(({ flagged }) => !flagged)).toBe(true);
    const inspected = await app.call('inspect_request', { id: 'row-0' });
    expect(inspected.structuredContent).toMatchObject({ ok: true, request: { flagged: true } });
    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
  });

  it.each(['--help', '-h'])(
    'prints standalone usage with %s without initializing MCP',
    async (flag) => {
      const app = launch([flag], { KERA_DATA_DIR: dataDir });
      expect(await app.closed).toEqual({ code: 0, signal: null });
      expect(app.stdout()).toMatch(/^Usage: kera-mcp/);
      expect(app.stdout()).toContain('--target <url>');
      expect(app.stderr()).toBe('');
      expect(readdirSync(dataDir)).toEqual([]);
    },
  );

  it('reports invalid startup arguments on stderr without echoing their contents', async () => {
    const app = launch([`--${fixtureSecret}`]);
    expect(await app.closed).toEqual({ code: 1, signal: null });
    expect(app.stdout()).toBe('');
    expect(app.stderr()).toContain('Check the startup flags');
    expect(app.stderr()).not.toContain(fixtureSecret);
  });

  it('keeps bind errors off stdout', async () => {
    const occupied = await listen();
    const upstream = await listen();
    const app = launch([
      '--target',
      url(port(upstream)),
      '--port',
      String(port(occupied)),
      '--data-dir',
      dataDir,
    ]);
    expect(await app.closed).toEqual({ code: 1, signal: null });
    expect(app.stdout()).toBe('');
    expect(app.stderr()).toContain('EADDRINUSE');
    expect(app.stderr()).not.toContain(dataDir);
  });
});
