import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { update } from '../src/commands/update.js';
import { write } from '../src/output.js';

const npm = vi.hoisted(() => vi.fn<() => Promise<{ stdout: string }>>());
vi.mock('node:child_process', async () => ({
  execFile: Object.assign(vi.fn(), { [(await import('node:util')).promisify.custom]: npm }),
}));
vi.mock('../src/output.js', () => ({ write: vi.fn() }));
const running = vi.hoisted(() => vi.fn<() => Promise<unknown[]>>());
vi.mock('@kera-internal/core', () => ({ listRuntimeLaunches: running }));

const registry = vi.fn<typeof fetch>();
const current = '1.9.0';
const latest = '1.10.0';
const originalArgs = process.argv;
let directory: string | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', registry);
  vi.stubEnv('npm_config_user_agent', undefined);
  running.mockResolvedValue([]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.argv = originalArgs;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

async function fakeInstallation(...path: string[]) {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'kera-update-')));
  const entrypoint = join(directory, ...path, 'kera-terminal', 'dist', 'index.js');
  await mkdir(dirname(entrypoint), { recursive: true });
  await writeFile(entrypoint, '');
  process.argv = [process.execPath, entrypoint];
  return directory;
}

describe('kera update', () => {
  it('prints the current version when already up to date', async () => {
    registry.mockResolvedValue(Response.json({ version: current }));
    await update([], current);
    expect(write).toHaveBeenCalledWith(`kera-terminal is already up to date (v${current})`);
    expect(npm).not.toHaveBeenCalled();
  });

  it.each([
    [latest, 'Update available'],
    ['1.8.0', 'No update available'],
  ])('reports %s with --check without starting npm', async (published, status) => {
    registry.mockResolvedValue(Response.json({ version: published }));
    await update(['--check', '--yes'], current);
    expect(write).toHaveBeenCalledWith(`${status}: current v${current}, latest v${published}.`);
    const [url, options] = registry.mock.calls[0] ?? [];
    expect(url).toBe('https://registry.npmjs.org/kera-terminal/latest');
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.redirect).toBe('error');
    expect(npm).not.toHaveBeenCalled();
  });

  it('reports a registry timeout without attempting an install', async () => {
    const signal = AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'));
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
    registry.mockRejectedValue(signal.reason);
    await expect(update(['--yes'], current)).rejects.toThrow('update check timed out');
    expect(timeout).toHaveBeenCalledWith(5000);
    expect(npm).not.toHaveBeenCalled();
  });

  it('reports an offline registry without exposing the transport error', async () => {
    registry.mockRejectedValue(new TypeError('fetch failed'));
    await expect(update(['--check'], current)).rejects.toThrow('Could not reach the npm registry');
    expect(npm).not.toHaveBeenCalled();
  });

  it('rejects invalid version metadata', async () => {
    registry.mockResolvedValue(Response.json({ version: 'not a version' }));
    await expect(update(['--yes'], current)).rejects.toThrow('invalid kera-terminal version');
    expect(npm).not.toHaveBeenCalled();
  });

  it('runs npm install for a verified global install and reports the installed version', async () => {
    const root = await fakeInstallation('node_modules');
    registry.mockResolvedValue(Response.json({ version: latest }));
    npm
      .mockResolvedValueOnce({ stdout: `${join(root, 'node_modules')}\n` })
      .mockImplementationOnce(async () => {
        const metadata = join(root, 'node_modules', 'kera-terminal', 'package.json');
        await writeFile(metadata, JSON.stringify({ version: '1.10.1' }));
        return { stdout: '' };
      });

    await update(['--yes'], current);

    expect(npm).toHaveBeenCalledTimes(2);
    const install = ['install', '-g', 'kera-terminal@latest'];
    if (process.platform === 'win32') {
      expect(npm).toHaveBeenLastCalledWith('cmd.exe', ['/d', '/c', 'npm.cmd', ...install], {
        cwd: dirname(process.execPath),
        timeout: undefined,
      });
    } else {
      expect(npm).toHaveBeenLastCalledWith('npm', install, { timeout: undefined });
    }
    expect(write).toHaveBeenCalledWith('Updated kera-terminal to v1.10.1.');
    expect(write).toHaveBeenCalledWith(expect.stringContaining('Start kera listen or kera ui'));
  });

  it('suggests kera restart when instances are still running the old version', async () => {
    const root = await fakeInstallation('node_modules');
    running.mockResolvedValue([{}, {}]);
    registry.mockResolvedValue(Response.json({ version: latest }));
    npm
      .mockResolvedValueOnce({ stdout: `${join(root, 'node_modules')}\n` })
      .mockImplementationOnce(async () => {
        const metadata = join(root, 'node_modules', 'kera-terminal', 'package.json');
        await writeFile(metadata, JSON.stringify({ version: '1.10.1' }));
        return { stdout: '' };
      });

    await update(['--yes'], current);

    expect(write).toHaveBeenCalledWith(expect.stringContaining('2 Kera instance(s)'));
    expect(write).toHaveBeenCalledWith(expect.stringContaining('kera restart --all'));
  });

  it.each([
    [['_npx', 'cache', 'node_modules'], 'npx --yes --package=kera-terminal@latest -- kera'],
    [['pnpm', 'global', '5', '.pnpm', 'node_modules'], 'pnpm add -g kera-terminal@latest'],
    [['yarn', 'global', 'node_modules'], 'yarn global add kera-terminal@latest'],
    [['project', 'node_modules'], 'npm install kera-terminal@latest'],
  ])('prints a manual command for %j', async (path, command) => {
    const root = await fakeInstallation(...path);
    registry.mockResolvedValue(Response.json({ version: latest }));
    npm.mockResolvedValueOnce({ stdout: `${root}\n` });

    await update(['--yes'], current);

    expect(npm).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      `Update available (v${current} → v${latest}). Run: ${command}`,
    );
  });
});
