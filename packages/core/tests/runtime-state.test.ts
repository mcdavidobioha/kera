import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  listRuntimeInstances,
  listRuntimeLaunches,
  registerRuntimeInstance,
  stopRuntimeInstances,
} from '../src/config/runtime-state.js';

let dataDir: string;
let registry: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-runtime-'));
  registry = join(dataDir, 'instances');
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const settings = {
  mode: 'listen',
  listenHost: '127.0.0.1',
  listenPort: 4000,
  uiPort: 4040,
  targetUrl: 'http://127.0.0.1:3000/?token=test-secret',
} as const;

function seed(pid: number, controlPort: number) {
  mkdirSync(registry, { recursive: true, mode: 0o700 });
  const key = '11'.repeat(32);
  writeFileSync(
    join(registry, `${String(pid)}-${key.slice(0, 32)}.json`),
    JSON.stringify({
      ...settings,
      pid,
      controlPort,
      key,
      startedAt: Date.now(),
    }),
    { mode: 0o600 },
  );
}

it('registers private metadata, resolves the live tunnel URL and removes the entry on close', async () => {
  const runtime = await registerRuntimeInstance(dataDir, settings, () => {});
  try {
    const [file] = readdirSync(registry);
    if (!file) throw new Error('Expected a runtime entry.');
    const path = join(registry, file);
    if (process.platform !== 'win32') {
      expect(statSync(registry).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(path, 'utf8')).not.toContain('test-secret');
    expect(await listRuntimeInstances(dataDir, { port: 4040 })).toMatchObject([
      {
        pid: process.pid,
        mode: 'listen',
        proxyUrl: 'http://127.0.0.1:4000',
        dashboardUrl: 'http://127.0.0.1:4040',
        targetUrl: 'http://127.0.0.1:3000/?token=%5BREDACTED%5D',
        tunnelUrl: null,
      },
    ]);
    const tunnelUrl = 'https://fixture.trycloudflare.com';
    runtime.updateTunnelUrl(tunnelUrl);
    expect(readFileSync(path, 'utf8')).toContain(tunnelUrl);
    const [instance] = await listRuntimeInstances(dataDir);
    expect(instance?.tunnelUrl).toBe(tunnelUrl);
    expect(instance).not.toHaveProperty('key');
    expect(instance).not.toHaveProperty('controlPort');
    expect(instance?.uptimeMs).toBeGreaterThanOrEqual(0);
    runtime.updateTunnelUrl(null);
    expect(readFileSync(path, 'utf8')).not.toContain(tunnelUrl);
  } finally {
    await runtime.close();
  }
  expect(readdirSync(registry)).toEqual([]);
});

it('prunes entries when their PID has exited', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)']);
  await once(child, 'exit');
  if (!child.pid) throw new Error('Expected a fixture PID.');
  seed(child.pid, 4001);
  expect(await listRuntimeInstances(dataDir)).toEqual([]);
  expect(readdirSync(registry)).toEqual([]);
});

it('does not signal a live unrelated PID or send a stop request to a reused control port', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  const closed = once(child, 'close');
  const methods: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    methods.push(request.method);
    response.writeHead(204).end();
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!child.pid || !address || typeof address === 'string') throw new Error('Missing fixture.');
    seed(child.pid, address.port);
    expect(await stopRuntimeInstances(dataDir, { pid: child.pid }, false)).toEqual({
      ambiguous: false,
      instances: [],
      results: [],
    });
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    expect(methods).toEqual(['GET']);
  } finally {
    server.close();
    child.kill('SIGKILL');
    await closed;
  }
});

it('keeps launch settings for restart out of the public instance view', async () => {
  const runtime = await registerRuntimeInstance(
    dataDir,
    { ...settings, dashboardEnabled: true, tunnelEnabled: false, dataDir },
    () => {},
  );
  try {
    const [instance] = await listRuntimeInstances(dataDir);
    expect(instance).not.toHaveProperty('dataDir');
    expect(instance).not.toHaveProperty('dashboardEnabled');
    expect(await listRuntimeLaunches(dataDir)).toMatchObject([
      {
        instance: { pid: process.pid },
        launch: {
          mode: 'listen',
          listenHost: '127.0.0.1',
          listenPort: 4000,
          uiPort: 4040,
          dashboardEnabled: true,
          tunnelEnabled: false,
          dataDir,
          targetUrl: 'http://127.0.0.1:3000/?token=%5BREDACTED%5D',
        },
      },
    ]);
  } finally {
    await runtime.close();
  }
});
