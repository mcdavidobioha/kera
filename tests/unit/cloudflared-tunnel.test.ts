import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as cloudflaredBinary from '../../packages/core/src/tunnel/cloudflared-binary.js';
import { CloudflaredTunnel } from '../../packages/core/src/tunnel/cloudflared-tunnel.js';

const { spawn, resolveCloudflared } = vi.hoisted(() => ({
  spawn: vi.fn(),
  resolveCloudflared: vi.fn<(dataDir: string, signal: AbortSignal) => Promise<string>>(),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
  spawn,
}));
vi.mock('../../packages/core/src/tunnel/cloudflared-binary.js', async (importOriginal) => ({
  ...(await importOriginal<typeof cloudflaredBinary>()),
  resolveCloudflared,
}));

class CloudflaredChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kill = vi.fn();
  pid: number | undefined = 4321;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  finish(code: number | null, signal: NodeJS.Signals | null = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}

let child: CloudflaredChild;
let tunnel: CloudflaredTunnel;

beforeEach(() => {
  child = new CloudflaredChild();
  spawn.mockReset().mockReturnValue(child);
  resolveCloudflared.mockReset().mockResolvedValue('/path/to/cloudflared');
  tunnel = new CloudflaredTunnel('/kera-data');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('CloudflaredTunnel', () => {
  it('waits for a validated HTTPS URL and edge registration, then closes once', async () => {
    vi.stubEnv('TUNNEL_UNIX_SOCKET', '/do-not-use.sock');
    vi.stubEnv('TUNNEL_TOKEN', 'do-not-use-token');
    const stdout = vi.spyOn(process.stdout, 'write');
    const ready = tunnel.start(4011);
    await Promise.resolve();
    expect(spawn).toHaveBeenCalledWith(
      '/path/to/cloudflared',
      expect.arrayContaining(['tunnel', '--config', '', '--url', 'http://127.0.0.1:4011']),
      expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] }),
    );
    const launchOptions = spawn.mock.calls[0]?.[2] as { env: NodeJS.ProcessEnv };
    expect(launchOptions.env).not.toHaveProperty('TUNNEL_UNIX_SOCKET');
    expect(launchOptions.env).not.toHaveProperty('TUNNEL_TOKEN');
    await expect(tunnel.start(4011)).rejects.toThrow('already running or starting');

    child.stdout.write('https://malformed.trycloudflare.com.evil.test\n');
    child.stderr.write('https://non-tls.trycloudflare.com:80\n');
    child.stdout.write('2026-01-01T00:00:00Z INF | https://webhook-');
    child.stdout.write('test.trycloudflare.com |\n');
    expect(tunnel.getStatus()).toEqual({ state: 'starting' });
    expect(tunnel.getUrl()).toBeNull();
    child.stderr.write('2026-01-01T00:00:01Z INF Registered tunnel connection connIndex=0\n');

    const handle = await ready;
    expect(handle.url).toBe('https://webhook-test.trycloudflare.com');
    expect(tunnel.getUrl()).toBe(handle.url);
    expect(tunnel.getStatus()).toEqual({ state: 'active', url: handle.url });
    const stopped = Promise.all([handle.close(), tunnel.close()]);
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    child.finish(null, 'SIGTERM');
    await stopped;
    expect(tunnel.getStatus()).toEqual({ state: 'idle' });
    expect(tunnel.getUrl()).toBeNull();
    expect(stdout).not.toHaveBeenCalled();
  });

  it('reports an executable that disappeared between resolution and spawn', async () => {
    child.pid = undefined;
    const ready = expect(tunnel.start(4000)).rejects.toThrow('could not find or download');
    await Promise.resolve();
    child.emit('error', Object.assign(new Error('/private/path'), { code: 'ENOENT' }));
    child.finish(null);
    await ready;
    expect(tunnel.getStatus()).toMatchObject({ state: 'failed' });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Local capture remains available'),
    );
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('/private/path'));
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('reports offline exits and redacts recognized credentials in child diagnostics', async () => {
    const ready = expect(tunnel.start(4000)).rejects.toThrow('Check internet access');
    await Promise.resolve();
    child.stderr.write('error from https://user:private@example.test/hook?token=hidden&page=1\n');
    child.finish(1);
    await ready;
    expect(tunnel.getStatus()).toMatchObject({ state: 'failed' });
    expect(console.error).toHaveBeenCalledWith(
      'cloudflared: error from https://[REDACTED]@example.test/hook?token=%5BREDACTED%5D&page=1',
    );
  });

  it('times out before edge registration and kills a child that ignores SIGTERM', async () => {
    vi.useFakeTimers();
    const ready = expect(tunnel.start(4000)).rejects.toThrow('Check internet access');
    await Promise.resolve();
    child.stderr.write('https://unregistered.trycloudflare.com\n');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(child.kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(2000);
    expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
    child.finish(null, 'SIGKILL');
    await ready;
    expect(tunnel.getUrl()).toBeNull();
    expect(tunnel.getStatus()).toMatchObject({ state: 'failed' });
  });

  it('stops pending startup and ignores stale handles on subsequent runs', async () => {
    const first = tunnel.start(4000);
    await Promise.resolve();
    child.stderr.write('https://first.trycloudflare.com\nRegistered tunnel connection\n');
    const handle = await first;
    child.finish(1);
    const status = tunnel.getStatus();
    expect(status.state).toBe('failed');
    if (status.state === 'failed') expect(status.message).toContain('exited');
    expect(tunnel.getUrl()).toBeNull();
    const nextChild = new CloudflaredChild();
    spawn.mockReturnValue(nextChild);
    vi.useFakeTimers();
    const ready = expect(tunnel.start(4000)).rejects.toThrow('was closed');
    await handle.close();
    expect(nextChild.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29_000);
    const closed = tunnel.close();
    expect(nextChild.kill.mock.calls).toEqual([['SIGTERM']]);
    await vi.advanceTimersByTimeAsync(1000);
    nextChild.finish(null, 'SIGTERM');
    await closed;
    await ready;
    expect(tunnel.getStatus()).toEqual({ state: 'idle' });
  });

  it('starts again after a close that is still waiting for cloudflared to exit', async () => {
    const first = tunnel.start(4000);
    await Promise.resolve();
    child.stderr.write('https://first.trycloudflare.com\nRegistered tunnel connection\n');
    await first;
    const closing = tunnel.close();
    expect(tunnel.getStatus()).toEqual({ state: 'idle' });
    const nextChild = new CloudflaredChild();
    spawn.mockReturnValue(nextChild);
    const second = tunnel.start(4000);
    expect(tunnel.getStatus()).toEqual({ state: 'starting' });
    expect(spawn).toHaveBeenCalledTimes(1);
    child.finish(null, 'SIGTERM');
    await closing;
    await vi.waitFor(() => {
      expect(spawn).toHaveBeenCalledTimes(2);
    });
    nextChild.stderr.write('https://second.trycloudflare.com\nRegistered tunnel connection\n');
    expect((await second).url).toBe('https://second.trycloudflare.com');
    expect(tunnel.getStatus()).toEqual({
      state: 'active',
      url: 'https://second.trycloudflare.com',
    });
  });

  it('cancels binary preparation on shutdown without spawning a tunnel', async () => {
    resolveCloudflared.mockImplementation(
      (_, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error('cancelled'));
            },
            { once: true },
          );
        }),
    );
    const ready = expect(tunnel.start(4000)).rejects.toThrow('was closed');
    expect(tunnel.getStatus()).toEqual({ state: 'starting' });
    await tunnel.close();
    await ready;
    expect(spawn).not.toHaveBeenCalled();
    expect(tunnel.getStatus()).toEqual({ state: 'idle' });
  });
});
