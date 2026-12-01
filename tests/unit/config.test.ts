import type { LookupAddress, LookupAllOptions } from 'node:dns';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseStartupArguments } from '../../packages/mcp/src/arguments.js';
import { loadConfig } from '../../packages/mcp/src/index.js';

const { lookup } = vi.hoisted(() => ({
  lookup: vi.fn<(hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]>>(),
}));
vi.mock('node:dns/promises', () => ({ lookup }));

const defaultTarget = 'http://localhost:3000';
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kera-config-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe('loadConfig', () => {
  it('sets safe defaults and provisions the default data directory', async () => {
    const config = await loadConfig({ targetUrl: defaultTarget }, {});

    expect(config).toEqual({
      targetUrl: defaultTarget,
      listenHost: '127.0.0.1',
      listenPort: 4000,
      dataDir: join(home, '.kera'),
      maxStoredRequests: 1000,
      maxBodyBytes: 1_048_576,
      redactionPolicy: 'redact',
      logLevel: 'info',
      tunnel: false,
    });
    expect(statSync(config.dataDir).isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect(statSync(config.dataDir).mode & 0o777).toBe(0o700);
    await expect(loadConfig({ targetUrl: defaultTarget }, {})).resolves.toEqual(config);
  });

  it('parses environment values and lets defined options override them', async () => {
    const env = {
      KERA_TARGET_URL: 'https://localhost:3000/hooks',
      KERA_LISTEN_HOST: '[::1]',
      KERA_LISTEN_PORT: ' 4200 ',
      KERA_DATA_DIR: '~/custom/captures',
      KERA_MAX_STORED_REQUESTS: '25',
      KERA_MAX_BODY_BYTES: '2048',
      KERA_REDACTION_POLICY: 'allow-unredacted-raw',
      KERA_LOG_LEVEL: 'warn',
    };

    await expect(loadConfig({ maxStoredRequests: 40, logLevel: undefined }, env)).resolves.toEqual({
      targetUrl: env.KERA_TARGET_URL,
      listenHost: '::1',
      listenPort: 4200,
      dataDir: join(home, 'custom', 'captures'),
      maxStoredRequests: 40,
      maxBodyBytes: 2048,
      redactionPolicy: 'allow-unredacted-raw',
      logLevel: 'warn',
      tunnel: false,
    });
    const explicit = join(home, 'explicit');
    await expect(
      loadConfig({ dataDir: explicit, redactionPolicy: 'redact' }, env),
    ).resolves.toMatchObject({
      dataDir: explicit,
      maxStoredRequests: 25,
      redactionPolicy: 'redact',
    });
  });

  it.each([
    [[], undefined, false],
    [[], 'false', false],
    [[], 'true', true],
    [['--tunnel'], undefined, true],
    [['--tunnel'], 'false', true],
  ] as const)('parses tunnel flags %j with KERA_TUNNEL=%s', async (args, setting, tunnel) => {
    await expect(
      loadConfig(parseStartupArguments([...args]), {
        KERA_TARGET_URL: defaultTarget,
        KERA_TUNNEL: setting,
      }),
    ).resolves.toMatchObject({ tunnel, listenHost: '127.0.0.1' });
  });

  it('rejects an unrecognized tunnel setting', async () => {
    await expect(
      loadConfig({}, { KERA_TARGET_URL: defaultTarget, KERA_TUNNEL: 'yes' }),
    ).rejects.toThrow('tunnel');
    expect(existsSync(join(home, '.kera'))).toBe(false);
  });

  it.each(['0.0.0.0', 'localhost', '::1'])(
    'rejects a tunnel with the listen address %s',
    async (listenHost) => {
      await expect(
        loadConfig({ targetUrl: defaultTarget, tunnel: true, listenHost }, {}),
      ).rejects.toThrow('Tunneling requires listenHost (KERA_LISTEN_HOST) to be 127.0.0.1');
      expect(existsSync(join(home, '.kera'))).toBe(false);
    },
  );

  it.each([
    ['targetUrl', undefined],
    ['targetUrl', 'ftp://example.test'],
    ['targetUrl', 'https:example.test'],
    ['targetUrl', 'http://localhost:0'],
    ['targetUrl', 'https://user:secret@example.test'],
    ['listenHost', 'http://localhost'],
    ['listenHost', '[localhost]'],
    ['listenPort', 0],
    ['listenPort', 65_536],
    ['listenPort', '0x1000'],
    ['listenPort', true],
    ['dataDir', ' '],
    ['dataDir', 'invalid\0path'],
    ['maxStoredRequests', 0],
    ['maxStoredRequests', '1.5'],
    ['maxBodyBytes', Infinity],
    ['redactionPolicy', 'disabled'],
    ['logLevel', 'trace'],
  ])('rejects an invalid %s without creating a data directory', async (field, value) => {
    await expect(loadConfig({ targetUrl: defaultTarget, [field]: value }, {})).rejects.toThrow(
      field,
    );
    expect(existsSync(join(home, '.kera'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'returns an absolute home-relative data directory even when HOME is relative',
    async () => {
      vi.stubEnv('HOME', relative(process.cwd(), home));
      await expect(loadConfig({ targetUrl: defaultTarget }, {})).resolves.toMatchObject({
        dataDir: join(home, '.kera'),
      });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not change permissions on an existing shared directory',
    async () => {
      const dataDir = join(home, 'shared');
      mkdirSync(dataDir);
      chmodSync(dataDir, 0o755);
      await expect(loadConfig({ targetUrl: defaultTarget, dataDir }, {})).rejects.toThrow('0700');
      expect(statSync(dataDir).mode & 0o777).toBe(0o755);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'rejects a data directory that is a symbolic link',
    async () => {
      const dataDir = join(home, 'link');
      symlinkSync(home, dataDir);
      await expect(loadConfig({ targetUrl: defaultTarget, dataDir }, {})).rejects.toThrow(
        'symbolic link',
      );
    },
  );

  it.each([
    ['http://localhost:4000', '127.0.0.1', 4000],
    ['http://[::1]:4000', 'localhost', 4000],
    ['http://[::ffff:127.0.0.1]:4000', '127.0.0.1', 4000],
    ['http://127.0.0.1:4000', '0.0.0.0', 4000],
    ['https://LOCALHOST.', '::1', 443],
  ])(
    'rejects a target at %s when listening on %s port %i',
    async (targetUrl, listenHost, listenPort) => {
      await expect(loadConfig({ targetUrl, listenHost, listenPort }, {})).rejects.toThrow(
        'own listener',
      );
      expect(existsSync(join(home, '.kera'))).toBe(false);
    },
  );

  it('checks all resolved addresses of distinct hostnames', async () => {
    lookup.mockResolvedValueOnce([
      { address: '192.0.2.15', family: 4 },
      { address: '192.0.2.20', family: 4 },
    ]);
    lookup.mockResolvedValueOnce([{ address: '192.0.2.20', family: 4 }]);

    await expect(
      loadConfig(
        {
          targetUrl: 'http://target.test:4000',
          listenHost: 'listener.test',
        },
        {},
      ),
    ).rejects.toThrow('own listener');
    expect(lookup).toHaveBeenCalledWith('target.test', { all: true });
    expect(lookup).toHaveBeenCalledWith('listener.test', { all: true });
  });

  it('checks custom localhost addresses as well as standard loopback aliases', async () => {
    lookup.mockResolvedValueOnce([
      { address: '127.0.0.1', family: 4 },
      { address: '192.0.2.20', family: 4 },
    ]);

    await expect(
      loadConfig({ targetUrl: 'http://localhost:4000', listenHost: '192.0.2.20' }, {}),
    ).rejects.toThrow('own listener');
  });

  it('resolves qualified and unqualified hostnames separately', async () => {
    lookup.mockResolvedValueOnce([{ address: '192.0.2.20', family: 4 }]);
    lookup.mockResolvedValueOnce([{ address: '192.0.2.21', family: 4 }]);

    await expect(
      loadConfig(
        { targetUrl: 'http://application.test.:4000', listenHost: 'application.test' },
        {},
      ),
    ).resolves.toMatchObject({ listenPort: 4000 });
    expect(lookup).toHaveBeenCalledWith('application.test.', { all: true });
    expect(lookup).toHaveBeenCalledWith('application.test', { all: true });
  });

  it('allows a same-port target that resolves to a distinct address', async () => {
    lookup.mockResolvedValueOnce([{ address: '192.0.2.20', family: 4 }]);
    await expect(loadConfig({ targetUrl: 'http://loopback:4000' }, {})).resolves.toMatchObject({
      listenPort: 4000,
    });
  });

  it('rejects a same-port configuration when the loop check cannot resolve a hostname', async () => {
    lookup.mockRejectedValueOnce(new Error('DNS unavailable'));
    await expect(loadConfig({ targetUrl: 'http://target.test:4000' }, {})).rejects.toThrow(
      'Could not resolve',
    );
  });
});
