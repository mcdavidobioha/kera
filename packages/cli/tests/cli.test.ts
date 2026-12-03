import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { openDatabase, RequestRepository, type RequestRecord } from '@kera-internal/core';
import {
  CallToolResultSchema,
  InitializeResultSchema,
  isJSONRPCResultResponse,
  JSONRPCMessageSchema,
  LATEST_PROTOCOL_VERSION,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestRecord } from '../../../tests/fixtures/request-record.js';
import packageMetadata from '../package.json' with { type: 'json' };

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

function launch(args: string[], settings: NodeJS.ProcessEnv = {}, nodeFlags: string[] = []) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('KERA_')),
  );
  const child = spawn(process.execPath, [...nodeFlags, executable, ...args], {
    cwd: dataDir,
    env: { ...env, KERA_DATA_DIR: dataDir, ...settings },
    stdio: ['pipe', 'pipe', 'pipe'],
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

async function reserveProxyPort() {
  const reserved = await serve();
  const released = once(reserved.server, 'close');
  reserved.server.close();
  await released;
  servers.delete(reserved.server);
  return reserved;
}

// The dashboard's default port must be unavailable for the "port is taken" test. Hold it
// ourselves, or accept that another process already does; retry if our own bind fails and the
// port is not occupied after all.
async function occupyDashboardPort() {
  const holder = createServer();
  servers.add(holder);
  const occupied = () =>
    new Promise<boolean>((resolve) => {
      const probe = connect(4040, localhost);
      probe.once('connect', () => {
        probe.destroy();
        resolve(true);
      });
      probe.once('error', () => {
        resolve(false);
      });
    });
  await vi.waitFor(
    async () => {
      if (!holder.listening) {
        await new Promise<void>((resolve) => {
          holder.once('listening', resolve).once('error', () => {
            resolve();
          });
          holder.listen(4040, localhost);
        });
      }
      expect(await occupied()).toBe(true);
    },
    { timeout: 10_000, interval: 50 },
  );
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
  it('serves the bundled dashboard and API from an isolated working directory', async () => {
    seed(requestRecord({ id: 'already-stored' }));
    const ui = await reserveProxyPort();
    const app = launch(['ui', '--port', String(ui.port)]);
    await vi.waitFor(
      () => {
        expect(app.stderr()).toContain(`Kera dashboard: ${ui.url}`);
      },
      {
        timeout: 5000,
      },
    );
    const html = await fetch(ui.url);
    expect(html.status).toBe(200);
    expect(await html.text()).toContain('id="request-list"');
    const list = await fetch(`${ui.url}/api/requests`);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      requests: [{ id: 'already-stored' }],
      replayEnabled: false,
    });
    expect((await fetch(`${ui.url}/app.js`)).status).toBe(200);
    for (const asset of [
      'providers.js',
      'icons.js',
      'address-pill.js',
      'session.js',
      'event-names.js',
      'request-list-model.js',
      'agent-prompt.js',
      'outcome-copy.js',
      'json-view.js',
      'first-run.js',
      'fonts/dm-sans-latin-variable.woff2',
      'kera-icon-dark.svg',
      'kera-icon-light.svg',
      'kera-logo-dark.svg',
      'kera-logo-light.svg',
    ]) {
      expect((await fetch(`${ui.url}/${asset}`)).status).toBe(200);
    }
    const live = await fetch(`${ui.url}/api/events`);
    expect(live.status).toBe(200);
    app.child.kill('SIGTERM');
    expect(await app.closed).toEqual({ code: 0, signal: null });
    await live.text();
  });

  it('starts the dashboard alongside the proxy and keeps their ports separate', async () => {
    const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
    const proxy = await reserveProxyPort();
    const ui = await reserveProxyPort();
    const app = launch(
      [
        'listen',
        upstream.url,
        '--port',
        String(proxy.port),
        '--dashboard',
        '--ui-port',
        String(ui.port),
      ],
      { KERA_UI_PORT: 'invalid-env-port' },
    );
    await vi.waitFor(
      () => {
        expect(app.stderr()).toContain('Kera listening');
      },
      { timeout: 5000 },
    );
    expect((await fetch(`${proxy.url}/dashboard-test`)).status).toBe(202);
    await vi.waitFor(
      async () => {
        expect(await (await fetch(`${ui.url}/api/requests`)).json()).toMatchObject({
          replayEnabled: true,
          requests: [{ path: '/dashboard-test', responseStatus: 202 }],
        });
      },
      { timeout: 5000 },
    );
    app.child.kill('SIGTERM');
    expect(await app.closed).toEqual({ code: 0, signal: null });
  });

  it('starts the dashboard by default and skips it with --no-dashboard', async () => {
    const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
    const withDashboard = await reserveProxyPort();
    const ui = await reserveProxyPort();
    const headless = await reserveProxyPort();
    const skipped = await reserveProxyPort();

    const first = launch([
      'listen',
      upstream.url,
      '--port',
      String(withDashboard.port),
      '--ui-port',
      String(ui.port),
    ]);
    await vi.waitFor(
      () => {
        expect(first.stderr()).toContain(`Kera proxy: ${withDashboard.url}`);
        expect(first.stderr()).toContain(`Kera dashboard: ${ui.url}`);
      },
      { timeout: 5000 },
    );
    expect((await fetch(`${ui.url}/api/requests`)).status).toBe(200);

    const second = launch([
      'listen',
      upstream.url,
      '--port',
      String(headless.port),
      '--no-dashboard',
    ]);
    await vi.waitFor(
      () => {
        expect(second.stderr()).toContain(`Kera proxy: ${headless.url}`);
      },
      { timeout: 5000 },
    );
    expect(second.stderr()).not.toContain('Kera dashboard');
    await expect(fetch(skipped.url)).rejects.toThrow();
    expect((await fetch(`${headless.url}/ping`)).status).toBe(202);

    const conflict = await run('listen', upstream.url, '--no-dashboard', '--ui-port', '4999');
    expect(conflict.code).toBe(1);
    expect(conflict.stderr).toContain('--ui-port cannot be combined with --no-dashboard');
  });

  describe('from the dashboard', () => {
    const stopRequest = (origin: string, pid: number) =>
      fetch(`${origin}/api/instances/${String(pid)}/stop`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'X-Kera-UI': '1',
          'X-Kera-Confirm': 'stop',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirm: true }),
      });

    async function startPair() {
      const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
      const first = await reserveProxyPort();
      const ui = await reserveProxyPort();
      const second = await reserveProxyPort();
      const main = launch([
        'listen',
        upstream.url,
        '--port',
        String(first.port),
        '--ui-port',
        String(ui.port),
        '--no-open',
      ]);
      const other = launch([
        'listen',
        upstream.url,
        '--port',
        String(second.port),
        '--no-dashboard',
      ]);
      await vi.waitFor(
        () => {
          expect(main.stderr()).toContain(`Kera dashboard: ${ui.url}`);
          expect(other.stderr()).toContain(`Kera proxy: ${second.url}`);
        },
        { timeout: 5000 },
      );
      return { main, other, ui, first, second };
    }

    const instancesSchema = z.object({
      instances: z.array(z.object({ pid: z.number(), current: z.boolean() })),
    });

    it('stops another Kera process from the dashboard', async () => {
      const { main, other, ui, first, second } = await startPair();
      const { instances } = instancesSchema.parse(
        await (await fetch(`${ui.url}/api/instances`)).json(),
      );
      const expected = [
        { pid: main.child.pid ?? 0, current: true },
        { pid: other.child.pid ?? 0, current: false },
      ].sort((a, b) => a.pid - b.pid);
      expect(instances).toEqual(expected);
      const response = await stopRequest(ui.url, other.child.pid ?? 0);
      expect(await response.json()).toEqual({ ok: true, state: 'stopped' });
      expect((await other.closed).code).toBe(0);
      await expect(fetch(second.url)).rejects.toThrow();
      expect((await fetch(`${first.url}/ping`)).status).toBe(202);
      expect(main.child.exitCode).toBeNull();
    });

    it('stops its own process from the dashboard', async () => {
      const { main, other, ui } = await startPair();
      const response = await stopRequest(ui.url, main.child.pid ?? 0);
      expect(await response.json()).toEqual({ ok: true, state: 'stopping', current: true });
      expect((await main.closed).code).toBe(0);
      const status = await run('status', '--json');
      const { instances } = z
        .object({ instances: z.array(z.object({ pid: z.number() })) })
        .parse(JSON.parse(status.stdout));
      expect(instances.map(({ pid }) => pid)).toEqual([other.child.pid]);
    });
  });

  describe.skipIf(process.platform === 'win32')('public URL', () => {
    const publicUrl = 'https://cli-switch.trycloudflare.com';

    function fakeCloudflared() {
      const script = join(dataDir, 'fake-cloudflared.cjs');
      writeFileSync(
        script,
        `process.stdout.write('${publicUrl}\\n');
process.stderr.write('Registered tunnel connection\\n');
setInterval(() => {}, 1000);
`,
      );
      writeFileSync(
        join(dataDir, 'cloudflared'),
        '#!/bin/sh\nexec "$KERA_FIXTURE_NODE" "$KERA_FIXTURE_SCRIPT"\n',
        { mode: 0o700 },
      );
      return { PATH: dataDir, KERA_FIXTURE_NODE: process.execPath, KERA_FIXTURE_SCRIPT: script };
    }

    const tunnelSchema = z.object({
      available: z.boolean(),
      state: z.enum(['off', 'starting', 'on', 'failed']),
      url: z.string().nullable(),
    });
    const readTunnel = async (origin: string) =>
      tunnelSchema.parse(await (await fetch(`${origin}/api/tunnel`)).json());
    const setTunnel = (origin: string, enabled: boolean) =>
      fetch(`${origin}/api/tunnel`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'X-Kera-UI': '1',
          'Content-Type': 'application/json',
          ...(enabled ? { 'X-Kera-Confirm': 'public' } : {}),
        },
        body: JSON.stringify({ enabled }),
      });
    const statusTunnelUrls = async () =>
      z
        .object({ instances: z.array(z.object({ tunnelUrl: z.string().nullable() })) })
        .parse(JSON.parse((await run('status', '--json')).stdout))
        .instances.map(({ tunnelUrl }) => tunnelUrl);

    it('turns the public URL on and off from the dashboard', async () => {
      const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
      const proxy = await reserveProxyPort();
      const ui = await reserveProxyPort();
      const listener = launch(
        [
          'listen',
          upstream.url,
          '--port',
          String(proxy.port),
          '--ui-port',
          String(ui.port),
          '--no-open',
        ],
        { ...fakeCloudflared(), KERA_TUNNEL: 'false' },
      );
      await vi.waitFor(
        () => {
          expect(listener.stderr()).toContain(`Kera dashboard: ${ui.url}`);
        },
        { timeout: 10_000 },
      );
      expect(await readTunnel(ui.url)).toEqual({ available: true, state: 'off', url: null });
      for (let round = 0; round < 2; round += 1) {
        expect((await setTunnel(ui.url, true)).status).toBe(200);
        await vi.waitFor(
          async () => {
            expect(await readTunnel(ui.url)).toEqual({
              available: true,
              state: 'on',
              url: publicUrl,
            });
          },
          { timeout: 10_000 },
        );
        expect(await statusTunnelUrls()).toEqual([publicUrl]);
        expect((await setTunnel(ui.url, false)).status).toBe(200);
        await vi.waitFor(
          async () => {
            expect((await readTunnel(ui.url)).state).toBe('off');
          },
          { timeout: 10_000 },
        );
        expect(await statusTunnelUrls()).toEqual([null]);
      }
    }, 30_000);

    it('turns the public URL on for another process from a standalone dashboard', async () => {
      const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
      const first = await reserveProxyPort();
      const second = await reserveProxyPort();
      const ui = await reserveProxyPort();
      const settings = { ...fakeCloudflared(), KERA_TUNNEL: 'false' };
      const listener = launch(
        ['listen', upstream.url, '--port', String(first.port), '--no-dashboard'],
        settings,
      );
      const viewer = launch(['ui', '--port', String(ui.port), '--no-open']);
      await vi.waitFor(
        () => {
          expect(listener.stderr()).toContain(`Kera proxy: ${first.url}`);
          expect(viewer.stderr()).toContain(`Kera dashboard: ${ui.url}`);
        },
        { timeout: 10_000 },
      );
      expect((await readTunnel(ui.url)).available).toBe(true);
      expect((await setTunnel(ui.url, true)).status).toBe(200);
      await vi.waitFor(
        async () => {
          expect(await readTunnel(ui.url)).toEqual({
            available: true,
            state: 'on',
            url: publicUrl,
          });
        },
        { timeout: 10_000 },
      );
      expect((await statusTunnelUrls()).filter(Boolean)).toEqual([publicUrl]);
      launch(['listen', upstream.url, '--port', String(second.port), '--no-dashboard'], settings);
      await vi.waitFor(
        async () => {
          expect((await readTunnel(ui.url)).available).toBe(false);
        },
        { timeout: 10_000 },
      );
    }, 30_000);
  });

  it('keeps the proxy running and warns when the default dashboard port is taken', async () => {
    const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
    const proxy = await reserveProxyPort();
    await occupyDashboardPort();
    const app = launch(['listen', upstream.url, '--port', String(proxy.port)]);
    await vi.waitFor(
      () => {
        expect(app.stderr()).toContain(`Kera proxy: ${proxy.url}`);
      },
      { timeout: 5000 },
    );
    expect(app.stderr()).toContain('Kera dashboard not started: port 4040 is not available');
    expect((await fetch(`${proxy.url}/still-works`)).status).toBe(202);
  });

  it('restarts a running listener onto a new process with the same settings', async () => {
    const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
    const proxy = await reserveProxyPort();
    const ui = await reserveProxyPort();
    const original = launch([
      'listen',
      upstream.url,
      '--port',
      String(proxy.port),
      '--ui-port',
      String(ui.port),
    ]);
    await vi.waitFor(
      () => {
        expect(original.stderr()).toContain(`Kera dashboard: ${ui.url}`);
      },
      { timeout: 5000 },
    );
    const oldPid = original.child.pid;

    const restarted = await run('restart', '--json');
    const output = JSON.parse(restarted.stdout) as {
      ok: boolean;
      results: {
        ok: boolean;
        oldPid: number;
        pid: number;
        proxyUrl: string;
        dashboardUrl: string;
      }[];
    };
    try {
      expect(restarted.code).toBe(0);
      expect(output.ok).toBe(true);
      expect(output.results).toHaveLength(1);
      const [result] = output.results;
      expect(result?.oldPid).toBe(oldPid);
      expect(result?.pid).not.toBe(oldPid);
      expect(result?.proxyUrl).toBe(proxy.url);
      expect(result?.dashboardUrl).toBe(ui.url);
      await original.closed;
      expect((await fetch(`${proxy.url}/after-restart`)).status).toBe(202);
      expect((await fetch(`${ui.url}/api/requests`)).status).toBe(200);
    } finally {
      await run('stop', '--all');
    }
  });

  it('restarts a headless listener without a dashboard and reports an empty registry', async () => {
    expect((await run('restart')).stdout).toBe('No running Kera listen or ui instance found\n');
    const upstream = await serve((_request, response) => response.writeHead(202).end('ok'));
    const proxy = await reserveProxyPort();
    const original = launch([
      'listen',
      upstream.url,
      '--port',
      String(proxy.port),
      '--no-dashboard',
    ]);
    await vi.waitFor(
      () => {
        expect(original.stderr()).toContain('Kera proxy:');
      },
      { timeout: 5000 },
    );
    const restarted = await run('restart', '--port', String(proxy.port), '--json');
    try {
      const output = JSON.parse(restarted.stdout) as {
        results: { ok: boolean; dashboardUrl: string | null }[];
      };
      expect(output.results).toMatchObject([{ ok: true, dashboardUrl: null }]);
      expect((await fetch(`${proxy.url}/headless`)).status).toBe(202);
    } finally {
      await run('stop', '--all');
    }
  });

  it('stops a standalone dashboard after garbage collection', async () => {
    const preload = join(dataDir, 'collect-garbage.mjs');
    writeFileSync(
      preload,
      `process.stdin.once('data', () => {
  globalThis.gc();
  process.stdin.destroy();
  process.stderr.write('Garbage collection complete\\n');
});
`,
    );
    const dashboard = await reserveProxyPort();
    const app = launch(['ui', '--port', String(dashboard.port)], {}, [
      '--expose-gc',
      '--import',
      pathToFileURL(preload).href,
    ]);
    await vi.waitFor(
      () => {
        expect(app.stderr()).toContain(`Kera dashboard: ${dashboard.url}`);
      },
      { timeout: 5000 },
    );
    app.child.stdin.write('collect\n');
    await vi.waitFor(
      () => {
        expect(app.stderr()).toContain('Garbage collection complete');
      },
      { timeout: 5000 },
    );

    const stopped = await run('stop', '--port', String(dashboard.port), '--json');
    expect(JSON.parse(stopped.stdout)).toEqual({
      ok: true,
      results: [{ pid: app.child.pid, state: 'stopped' }],
    });
    expect(await app.closed).toEqual({ code: 0, signal: null });
  });

  it('reports active instances and gracefully stops the selected proxy and dashboard', async () => {
    expect((await run('status')).stdout).toBe('No active Kera instances running\n');
    expect((await run('stop', '--pid', String(process.pid))).stdout).toBe(
      'No running Kera instance found\n',
    );
    const upstream = await serve((_request, response) => response.end('fixture'));
    const proxy = await reserveProxyPort();
    const dashboard = await reserveProxyPort();
    const standalone = await reserveProxyPort();
    const listener = launch([
      'listen',
      upstream.url,
      '--port',
      String(proxy.port),
      '--dashboard',
      '--ui-port',
      String(dashboard.port),
    ]);
    const viewer = launch(['ui', '--port', String(standalone.port)]);
    await vi.waitFor(
      () => {
        expect(listener.stderr()).toContain('Kera listening on');
        expect(viewer.stderr()).toContain('Kera dashboard:');
      },
      { timeout: 5000 },
    );
    const snapshot = await run('status', '--json');
    expect(snapshot.code).toBe(0);
    const parsed = z
      .object({
        instances: z.array(z.looseObject({ pid: z.number(), uptimeMs: z.number() })),
      })
      .parse(JSON.parse(snapshot.stdout));
    expect(parsed.instances).toHaveLength(2);
    expect(parsed.instances.find(({ pid }) => pid === listener.child.pid)).toMatchObject({
      mode: 'listen',
      proxyUrl: proxy.url,
      dashboardUrl: dashboard.url,
      tunnelUrl: null,
    });
    expect(parsed.instances.find(({ pid }) => pid === viewer.child.pid)).toMatchObject({
      mode: 'ui',
      proxyUrl: null,
      dashboardUrl: standalone.url,
    });
    const ambiguous = await run('stop');
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain('More than one Kera instance matches');
    expect(await (await fetch(`${proxy.url}/retained`)).text()).toBe('fixture');
    const stopped = await run('stop', '--port', String(dashboard.port), '--json');
    expect(stopped.code).toBe(0);
    expect(JSON.parse(stopped.stdout)).toEqual({
      ok: true,
      results: [{ pid: listener.child.pid, state: 'stopped' }],
    });
    expect(await listener.closed).toEqual({ code: 0, signal: null });
    await expect(fetch(proxy.url)).rejects.toThrow();
    await expect(fetch(dashboard.url)).rejects.toThrow();
    expect((await fetch(`${standalone.url}/api/requests`)).status).toBe(200);
    expect((await run('stop', '--all')).stdout).toContain(
      `Stopped Kera instance ${String(viewer.child.pid)}.`,
    );
    expect(await viewer.closed).toEqual({ code: 0, signal: null });
    expect(readdirSync(join(dataDir, 'instances'))).toEqual([]);
    expect(JSON.parse((await run('requests', '--json')).stdout)).toMatchObject([
      { path: '/retained' },
    ]);
  });

  it('reports a stop timeout without force-killing a proxy draining an active response', async () => {
    let pendingResponse: ServerResponse | undefined;
    const upstream = await serve((_request, response) => {
      pendingResponse = response;
      response.write('first chunk');
    });
    const proxy = await reserveProxyPort();
    const listener = launch(['listen', upstream.url, '--port', String(proxy.port)]);
    await vi.waitFor(
      () => {
        expect(listener.stderr()).toContain('Kera listening on');
      },
      { timeout: 5000 },
    );
    const request = await fetch(proxy.url);
    try {
      const stopped = await run('stop', '--pid', String(listener.child.pid), '--json');
      expect(stopped.code).toBe(1);
      expect(JSON.parse(stopped.stdout)).toEqual({
        ok: false,
        results: [{ pid: listener.child.pid, state: 'timeout' }],
      });
      expect(listener.child.exitCode).toBeNull();
    } finally {
      pendingResponse?.end();
      await request.text();
    }
    expect(await listener.closed).toEqual({ code: 0, signal: null });
    expect(readdirSync(join(dataDir, 'instances'))).toEqual([]);
  });

  it('keeps help, version, and argument errors in JSON when requested', async () => {
    const help = await run('requests', '--json', '--help');
    expect(help.code).toBe(0);
    expect(JSON.parse(help.stdout)).toHaveProperty('help');
    expect(help.stdout).toContain('Usage: kera');
    expect(help.stdout).toContain('update');
    const version = await run('--version', '--json');
    expect(version.code).toBe(0);
    expect(JSON.parse(version.stdout)).toEqual({ version: packageMetadata.version });
    const invalid = await run('requests', '--limit', '0', '--json');
    expect(invalid.code).toBe(1);
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      ok: false,
      error: { message: '--limit must be a whole number from 1 to 1000.' },
    });
  });

  it.each(['--version', '-v'])('prints the exact CLI package version with %s', async (flag) => {
    expect(await run(flag)).toEqual({
      code: 0,
      signal: null,
      stdout: `${packageMetadata.version}\n`,
      stderr: '',
    });
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it('inspects compressed captures without a target and honors the configured expansion limit', async () => {
    const body = gzipSync(JSON.stringify({ token: 'secret_123', padding: 'x'.repeat(4096) }));
    seed(
      requestRecord({
        responseHeaders: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        responseBody: body,
        responseBodySize: body.length,
      }),
    );

    const inspected = await run('inspect', 'capture-1', '--json');
    expect(inspected.code).toBe(0);
    expect(JSON.parse(inspected.stdout)).toMatchObject({
      ok: true,
      request: { responseBody: { format: 'json', value: { token: '[REDACTED]' } } },
    });
    expect(inspected.stdout).not.toContain('secret_123');

    const limited = launch(['inspect', 'capture-1', '--json'], { KERA_MAX_BODY_BYTES: '256' });
    expect(await limited.closed).toEqual({ code: 0, signal: null });
    expect(JSON.parse(limited.stdout())).toMatchObject({
      ok: true,
      request: {
        responseBody: {
          format: 'omitted',
          reason:
            'Compressed (gzip) body could not be safely decompressed within inspection limit.',
        },
      },
    });
  });

  it('lists matching traffic before the limit and inspects bounded, redacted captures', async () => {
    const body = Buffer.from('{"token":"fake-body-secret","kind":"demo"}');
    seed(
      requestRecord({
        id: 'failure',
        provider: 'stripe',
        path: '/webhook/stripe',
        rawQuery: 'access_token=fake-query-secret&mode=test',
        responseStatus: 503,
        requestHeaders: {
          authorization: 'Bearer fake-header-secret',
          'content-type': 'application/json',
          'x-example': '\u009b',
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
          rawQuery: 'access_token=%5BREDACTED%5D&mode=test',
          requestHeaders: { authorization: '[REDACTED]', 'x-example': '\u009b' },
        },
      });
      expect(inspected.stdout).not.toContain('fake-header-secret');
      expect(inspected.stdout).not.toContain('fake-body-secret');
      expect(inspected.stdout).not.toContain('fake-query-secret');
      expect(inspected.stdout).not.toContain('\u001b');
      expect(inspected.stdout).not.toContain('\u009b');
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
    const reserved = await reserveProxyPort();

    const listener = launch(
      ['listen', String(upstream.port), '--port', String(reserved.port), '--json'],
      { PATH: dataDir, KERA_TUNNEL: 'true' },
    );
    await vi.waitFor(
      () => {
        expect(listener.stderr()).toContain(`Kera listening on 127.0.0.1:${String(reserved.port)}`);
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
    expect(listener.stderr()).not.toMatch(/cloudflared|Public webhook URL/);
    await expect(fetch(`${reserved.url}/test`)).rejects.toThrow();
  });

  it.skipIf(process.platform === 'win32')(
    'shows the opt-in tunnel in the dashboard and keeps child output off the JSON feed',
    async () => {
      const upstream = await serve((_request, response) => {
        response.end('forwarded');
      });
      const reserved = await reserveProxyPort();
      const dashboard = await reserveProxyPort();
      const childScript = join(dataDir, 'fake-cloudflared.cjs');
      writeFileSync(
        childScript,
        `process.stdout.write('https://cli-fixture.trycloudflare.com\\n');
process.stderr.write('Registered tunnel connection\\n');
const parent = process.ppid;
const timer = setInterval(() => {
  if (process.ppid !== parent) clearInterval(timer);
}, 100);
`,
      );
      writeFileSync(
        join(dataDir, 'cloudflared'),
        '#!/bin/sh\nexec "$KERA_FIXTURE_NODE" "$KERA_FIXTURE_SCRIPT"\n',
        { mode: 0o700 },
      );
      const args = [
        'listen',
        upstream.url,
        '--port',
        String(reserved.port),
        '--dashboard',
        '--ui-port',
        String(dashboard.port),
        '--tunnel',
        '--json',
      ];
      const listener = launch(args, {
        PATH: dataDir,
        KERA_TUNNEL: 'false',
        KERA_FIXTURE_NODE: process.execPath,
        KERA_FIXTURE_SCRIPT: childScript,
      });
      await vi.waitFor(
        () => {
          expect(listener.stderr()).toContain(
            'Public webhook URL: https://cli-fixture.trycloudflare.com',
          );
        },
        { timeout: 8_000 },
      );
      expect(listener.stderr()).toContain('cloudflared: Registered tunnel connection');
      expect(listener.stdout()).toBe('');
      const events = await fetch(`${dashboard.url}/api/events`, {
        signal: AbortSignal.timeout(3000),
      });
      expect(events.headers.get('content-type')).toContain('text/event-stream');
      const reader = events.body?.getReader();
      if (!reader) throw new Error('Expected dashboard event stream');
      try {
        const decoder = new TextDecoder();
        let message = '';
        while (!message.includes('\n\n')) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (!(chunk.value instanceof Uint8Array))
            throw new Error('Expected dashboard event bytes');
          message += decoder.decode(chunk.value, { stream: true });
        }
        expect(message).toContain(
          'event: ready\ndata: {"tunnelUrl":"https://cli-fixture.trycloudflare.com"',
        );
      } finally {
        await reader.cancel();
      }
      const response = await fetch(`${reserved.url}/tunnel-test`);
      expect(await response.text()).toBe('forwarded');
      await vi.waitFor(
        () => {
          expect(JSON.parse(listener.stdout())).toMatchObject({ path: '/tunnel-test' });
        },
        { timeout: 5_000 },
      );
      const running = await run('status', '--json');
      expect(JSON.parse(running.stdout)).toMatchObject({
        instances: [
          { pid: listener.child.pid, tunnelUrl: 'https://cli-fixture.trycloudflare.com' },
        ],
      });
      const stopped = await run('stop', '--pid', String(listener.child.pid), '--json');
      // `stop` only waits three seconds, which a busy CI runner can exceed while the tunnel child
      // exits; the listener's own clean exit is the contract this test checks.
      expect(JSON.parse(stopped.stdout)).toMatchObject({ results: [{ pid: listener.child.pid }] });
      expect(await listener.closed).toEqual({ code: 0, signal: null });
      expect(listener.stdout()).not.toContain('\u001b');
      expect(listener.stdout().trim().split('\n')).toHaveLength(1);
    },
  );

  it('serves MCP stdio from kera mcp with protocol-clean stdout', async () => {
    const upstream = await serve((_request, response) => response.writeHead(204).end());
    const proxy = await reserveProxyPort();
    const app = launch([
      'mcp',
      '--target',
      upstream.url,
      '--host',
      localhost,
      '--port',
      String(proxy.port),
      '--data-dir',
      dataDir,
      '--max-requests',
      '5',
      '--max-body-bytes',
      '4096',
      '--log-level',
      'debug',
    ]);
    let requestId = 0;
    async function rpc(method: string, params?: Record<string, unknown>) {
      const id = ++requestId;
      app.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return await vi.waitFor(
        () => {
          const messages = app
            .stdout()
            .split('\n')
            .slice(0, -1)
            .map((line) => JSONRPCMessageSchema.parse(JSON.parse(line)));
          const response = messages.find((message) => 'id' in message && message.id === id);
          if (!response)
            throw new Error(`No response for ${method}. Server stderr: ${app.stderr()}`);
          if (!isJSONRPCResultResponse(response)) {
            throw new Error(`Unexpected JSON-RPC error for ${method}`);
          }
          return response.result;
        },
        { timeout: 5_000 },
      );
    }

    const initialized = InitializeResultSchema.parse(
      await rpc('initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'kera-cli-test', version: '1.0.0' },
      }),
    );
    expect(initialized.serverInfo.name).toBe('kera');
    app.child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const tools = ListToolsResultSchema.parse(await rpc('tools/list'));
    expect(tools.tools.map(({ name }) => name)).toContain('inspect_request');
    const response = await fetch(`${proxy.url}/kera-mcp?token=secret`);
    expect(response.status).toBe(204);
    await response.text();
    const listed = CallToolResultSchema.parse(
      await rpc('tools/call', {
        name: 'list_requests',
        arguments: { path_contains: '/kera-mcp', limit: 1 },
      }),
    );
    const { requests } = z
      .object({ requests: z.array(z.object({ id: z.string() })) })
      .parse(listed.structuredContent);
    const captured = requests[0];
    if (!captured) throw new Error('Expected kera mcp to capture the fixture request.');
    const inspected = CallToolResultSchema.parse(
      await rpc('tools/call', {
        name: 'inspect_request',
        arguments: { id: captured.id },
      }),
    );
    expect(inspected.structuredContent).toMatchObject({
      ok: true,
      request: { path: '/kera-mcp', rawQuery: 'token=%5BREDACTED%5D' },
    });
    app.child.stdin.end();
    expect(await app.closed).toEqual({ code: 0, signal: null });
    const lines = app.stdout().split('\n');
    expect(lines.pop()).toBe('');
    expect(lines).toHaveLength(requestId);
    for (const line of lines) {
      expect(line).toBe(line.trim());
      JSONRPCMessageSchema.parse(JSON.parse(line));
    }
    expect(app.stderr()).toContain('Kera MCP server is ready.');
  });

  it('reports invalid MCP startup flags on stderr even when --json is supplied', async () => {
    const result = await run('mcp', '--target', 'http://127.0.0.1:3000', '--json');
    expect(result).toMatchObject({ code: 1, stdout: '' });
    expect(result.stderr).toContain('Check the startup flags');
  });
});
