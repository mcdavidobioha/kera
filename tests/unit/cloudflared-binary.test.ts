import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCloudflared } from '../../packages/core/src/tunnel/cloudflared-binary.js';

const { resolveWrapper } = vi.hoisted(() => ({ resolveWrapper: vi.fn<() => string>() }));
vi.mock('node:module', () => ({ createRequire: () => ({ resolve: resolveWrapper }) }));

const binary = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
let dataDir: string;
let packageBin: string;
let wrapper: string;

function executable(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '', { mode: 0o700 });
  return path;
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-cloudflared-'));
  wrapper = join(dataDir, 'wrapper.cjs');
  packageBin = join(dataDir, 'package', 'bin', binary);
  resolveWrapper.mockReset().mockReturnValue(wrapper);
  vi.stubEnv('PATH', join(dataDir, 'missing'));
  vi.stubEnv('KERA_CLOUDFLARED_PATH', undefined);
  writeFileSync(
    wrapper,
    `
const fs = require('node:fs');
if (process.argv[3] === 'install') {
  process.stdout.write('installer progress on stdout\\n');
  process.stderr.write('installer diagnostic on stderr\\n');
  if (process.env.KERA_FIXTURE_OFFLINE) process.exit(1);
  fs.writeFileSync(process.env.CLOUDFLARED_BIN, '', { mode: 0o700 });
} else {
  process.stdout.write((process.env.CLOUDFLARED_BIN || ${JSON.stringify(packageBin)}) + '\\n');
}
`,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('cloudflared executable resolution', () => {
  it('prefers an explicit executable even when both PATH and the package provide one', async () => {
    const override = executable(join(dataDir, 'override with spaces', binary));
    executable(join(dataDir, 'system', binary));
    executable(packageBin);
    vi.stubEnv('KERA_CLOUDFLARED_PATH', override);
    vi.stubEnv('PATH', join(dataDir, 'system'));
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).resolves.toBe(override);
    expect(resolveWrapper).not.toHaveBeenCalled();
  });

  it('reports an invalid explicit override without falling back', async () => {
    executable(join(dataDir, 'system', binary));
    vi.stubEnv('PATH', join(dataDir, 'system'));
    vi.stubEnv('KERA_CLOUDFLARED_PATH', join(dataDir, 'absent'));
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).rejects.toThrow(
      'Set KERA_CLOUDFLARED_PATH to an executable file',
    );
    expect(resolveWrapper).not.toHaveBeenCalled();
  });

  it('uses the first system executable on PATH and skips package manager shims', async () => {
    const shimDir = join(dataDir, 'node_modules', '.bin');
    executable(join(shimDir, binary));
    const system = executable(join(dataDir, 'system', binary));
    executable(join(dataDir, 'second', binary));
    executable(packageBin);
    vi.stubEnv('PATH', [shimDir, dirname(system), join(dataDir, 'second')].join(delimiter));
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).resolves.toBe(system);
    expect(resolveWrapper).not.toHaveBeenCalled();
  });

  it('uses the package bin when PATH has no native executable and ignores wrapper overrides', async () => {
    executable(packageBin);
    vi.stubEnv('CLOUDFLARED_BIN', executable(join(dataDir, 'other', binary)));
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).resolves.toBe(
      packageBin,
    );
    expect(resolveWrapper).toHaveBeenCalledWith('cloudflared/lib/cloudflared.js');
  });

  it('captures all wrapper output during first-use download and reuses the cached executable offline', async () => {
    const stdout = vi.spyOn(process.stdout, 'write');
    const cached = join(dataDir, binary);
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).resolves.toBe(cached);
    vi.stubEnv('KERA_FIXTURE_OFFLINE', '1');
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).resolves.toBe(cached);
    expect(stdout).not.toHaveBeenCalled();
  });

  it('reports an actionable failure when offline with no executable', async () => {
    vi.stubEnv('KERA_FIXTURE_OFFLINE', '1');
    const stdout = vi.spyOn(process.stdout, 'write');
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).rejects.toThrow(
      /Check internet access to GitHub.*KERA_CLOUDFLARED_PATH/,
    );
    expect(stdout).not.toHaveBeenCalled();
  });

  it('can reuse the cache even if the wrapper is unavailable', async () => {
    const cached = executable(join(dataDir, binary));
    resolveWrapper.mockImplementation(() => {
      throw new Error('Missing wrapper');
    });
    await expect(resolveCloudflared(dataDir, new AbortController().signal)).resolves.toBe(cached);
  });
});
