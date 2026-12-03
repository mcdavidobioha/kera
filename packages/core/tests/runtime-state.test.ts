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
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  listRuntimeInstances,
  listRuntimeLaunches,
  registerRuntimeInstance,
  setRuntimeTunnel,
  stopRuntimeInstances,
  type RuntimeTunnelControl,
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

function fakeTunnel(state: ReturnType<RuntimeTunnelControl['state']> = 'idle') {
  const calls: string[] = [];
  const control: RuntimeTunnelControl & { current: typeof state } = {
    current: state,
    state: () => control.current,
    start: () => calls.push('start'),
    stop: () => calls.push('stop'),
  };
  return { control, calls };
}

it('restarts with the tunnel as it is now, not as it was launched', async () => {
  const { control } = fakeTunnel('active');
  const runtime = await registerRuntimeInstance(
    dataDir,
    { ...settings, tunnelEnabled: false },
    () => {},
    control,
  );
  try {
    const launched = () =>
      listRuntimeLaunches(dataDir).then(([match]) => match?.launch.tunnelEnabled);
    expect(await launched()).toBe(true);
    control.current = 'starting';
    expect(await launched()).toBe(true);
    control.current = 'idle';
    expect(await launched()).toBe(false);
  } finally {
    await runtime.close();
  }
});

it('keeps a tunnel started by the launch flags when the live state is idle after a failure', async () => {
  const { control } = fakeTunnel('failed');
  const runtime = await registerRuntimeInstance(
    dataDir,
    { ...settings, tunnelEnabled: true },
    () => {},
    control,
  );
  try {
    expect((await listRuntimeLaunches(dataDir))[0]?.launch.tunnelEnabled).toBe(true);
  } finally {
    await runtime.close();
  }
});

it('lists the tunnel state and null without tunnel control', async () => {
  const { control } = fakeTunnel();
  const runtime = await registerRuntimeInstance(dataDir, settings, () => {}, control);
  try {
    expect((await listRuntimeInstances(dataDir))[0]?.tunnelState).toBe('idle');
    control.current = 'active';
    expect((await listRuntimeInstances(dataDir))[0]?.tunnelState).toBe('active');
  } finally {
    await runtime.close();
  }
  const bare = await registerRuntimeInstance(dataDir, settings, () => {});
  try {
    expect((await listRuntimeInstances(dataDir))[0]?.tunnelState).toBeNull();
  } finally {
    await bare.close();
  }
});

it('starts and stops the tunnel through the control channel', async () => {
  const { control, calls } = fakeTunnel();
  const runtime = await registerRuntimeInstance(dataDir, settings, () => {}, control);
  try {
    expect(await setRuntimeTunnel(dataDir, process.pid, true)).toBe('accepted');
    expect(await setRuntimeTunnel(dataDir, process.pid, false)).toBe('accepted');
    expect(await setRuntimeTunnel(dataDir, process.pid, false)).toBe('accepted');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual(['start', 'stop', 'stop']);
  } finally {
    await runtime.close();
  }
});

it('refuses a tunnel command signed for another action', async () => {
  const { control, calls } = fakeTunnel();
  const runtime = await registerRuntimeInstance(dataDir, settings, () => {}, control);
  try {
    const [file] = readdirSync(registry);
    const entry = JSON.parse(readFileSync(join(registry, file ?? ''), 'utf8')) as {
      key: string;
      controlPort: number;
    };
    const send = (path: string, signedFor: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const nonce = randomBytes(16).toString('hex');
        const proof = createHmac('sha256', Buffer.from(entry.key, 'hex'))
          .update(`client:${signedFor}:${nonce}`)
          .digest('hex');
        request(
          {
            hostname: '127.0.0.1',
            port: entry.controlPort,
            path,
            method: 'POST',
            agent: false,
            headers: { 'X-Kera-Nonce': nonce, 'X-Kera-Proof': proof },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        )
          .on('error', reject)
          .end();
      });
    expect(await send('/tunnel/on', 'POST')).toBe(404);
    expect(await send('/tunnel/on', 'GET')).toBe(404);
    expect(await send('/tunnel/on', 'TUNNEL-OFF')).toBe(404);
    expect(await send('/tunnel/off', 'TUNNEL-ON')).toBe(404);
    expect(await send('/tunnel/on', 'TUNNEL-ON')).toBe(204);
    expect(calls).toEqual(['start']);
  } finally {
    await runtime.close();
  }
});

it('reports unsupported, not-found and unavailable tunnel commands', async () => {
  expect(await setRuntimeTunnel(dataDir, process.pid, true)).toBe('not-found');
  const bare = await registerRuntimeInstance(dataDir, settings, () => {});
  try {
    expect(await setRuntimeTunnel(dataDir, process.pid, true)).toBe('unsupported');
  } finally {
    await bare.close();
  }
  const { control, calls } = fakeTunnel();
  const open = await registerRuntimeInstance(
    dataDir,
    { ...settings, listenHost: '0.0.0.0' },
    () => {},
    control,
  );
  try {
    expect(await setRuntimeTunnel(dataDir, process.pid, true)).toBe('unsupported');
    expect(calls).toEqual([]);
  } finally {
    await open.close();
  }
});

it('refuses a replayed control request', async () => {
  const { control } = fakeTunnel();
  const runtime = await registerRuntimeInstance(dataDir, settings, () => {}, control);
  try {
    const [file] = readdirSync(registry);
    const entry = JSON.parse(readFileSync(join(registry, file ?? ''), 'utf8')) as {
      key: string;
      controlPort: number;
    };
    const nonce = randomBytes(16).toString('hex');
    const proof = createHmac('sha256', Buffer.from(entry.key, 'hex'))
      .update(`client:GET:${nonce}`)
      .digest('hex');
    const send = () =>
      new Promise<number | undefined>((resolve, reject) => {
        request(
          {
            hostname: '127.0.0.1',
            port: entry.controlPort,
            path: '/instance',
            method: 'GET',
            agent: false,
            headers: { 'X-Kera-Nonce': nonce, 'X-Kera-Proof': proof },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        )
          .on('error', reject)
          .end();
      });
    expect(await send()).toBe(204);
    expect(await send()).toBe(404);
  } finally {
    await runtime.close();
  }
});

it('offers no tunnel control to an instance that listens beyond loopback', async () => {
  const { control } = fakeTunnel();
  const runtime = await registerRuntimeInstance(
    dataDir,
    { ...settings, listenHost: '0.0.0.0' },
    () => {},
    control,
  );
  try {
    expect((await listRuntimeInstances(dataDir))[0]?.tunnelState).toBeNull();
  } finally {
    await runtime.close();
  }
});

it('refuses tunnel commands once the instance is shutting down', async () => {
  const { control, calls } = fakeTunnel();
  // A stop request makes the process signal itself; trap it so the test worker survives.
  const onTerm = () => undefined;
  process.on('SIGTERM', onTerm);
  const runtime = await registerRuntimeInstance(dataDir, settings, () => {}, control);
  try {
    const [file] = readdirSync(registry);
    const entry = JSON.parse(readFileSync(join(registry, file ?? ''), 'utf8')) as {
      key: string;
      controlPort: number;
    };
    const send = (path: string, action: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const nonce = randomBytes(16).toString('hex');
        const proof = createHmac('sha256', Buffer.from(entry.key, 'hex'))
          .update(`client:${action}:${nonce}`)
          .digest('hex');
        request(
          {
            hostname: '127.0.0.1',
            port: entry.controlPort,
            path,
            method: 'POST',
            agent: false,
            headers: { 'X-Kera-Nonce': nonce, 'X-Kera-Proof': proof },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        )
          .on('error', reject)
          .end();
      });
    expect(await send('/instance', 'POST')).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await send('/tunnel/on', 'TUNNEL-ON')).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
  } finally {
    await runtime.close();
    process.off('SIGTERM', onTerm);
  }
});
