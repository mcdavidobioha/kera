import type { LookupAddress, LookupAllOptions } from 'node:dns';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSafeReplayRedirect,
  resolveReplayDestination,
} from '../../packages/core/src/replay/destination-guard.js';

const { lookup } = vi.hoisted(() => ({
  lookup: vi.fn<(hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]>>(),
}));
vi.mock('node:dns/promises', () => ({ lookup }));

const listener = { listenHost: '127.0.0.1', listenPort: 4000 };
afterEach(() => lookup.mockReset());

describe('replay destination guard', () => {
  it.each([
    'ftp://127.0.0.1:3000/',
    'file:///path',
    'https://user:password@public.example/',
    'http://169.254.169.254/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[fd00:ec2::254]/',
    'http://[fd20:ce::254]/',
    'http://100.100.100.200/',
    'http://168.63.129.16/',
    'http://0.0.0.0/',
    'http://224.0.0.1/',
    'http://[ff02::1]/',
    'http://[fe80::1]/',
    'http://[64:ff9b::a9fe:a9fe]/',
  ])('blocks an ineligible target: %s', async (targetUrl) => {
    await expect(resolveReplayDestination({ ...listener, targetUrl })).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    ['127.0.0.1', 4],
    ['192.168.0.5', 4],
    ['[::1]', 6],
    ['[fd00::5]', 6],
  ])('allows an explicitly configured local address: %s', async (host, family) => {
    const target = await resolveReplayDestination({
      ...listener,
      targetUrl: `http://${host}:3000`,
    });
    expect(target.family).toBe(family);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('allows only loopback answers for localhost and rejects a self-target', async () => {
    lookup.mockResolvedValue([
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ]);
    const target = await resolveReplayDestination({
      ...listener,
      targetUrl: 'http://localhost:3000',
    });
    expect(target.matches({ remoteAddress: '127.0.0.1', remotePort: 3000 })).toBe(true);
    await expect(
      resolveReplayDestination({ ...listener, targetUrl: 'http://localhost:4000' }),
    ).rejects.toThrow('own listener');
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    await expect(
      resolveReplayDestination({ ...listener, targetUrl: 'http://localhost:3000' }),
    ).rejects.toThrow('blocked address');
  });

  it.each(['127.0.0.1', '10.0.0.5', '169.254.169.254', '::ffff:127.0.0.1', 'fd00::4'])(
    'rejects hostnames that resolve to blocked or local addresses, even with a public answer: %s',
    async (address) => {
      lookup.mockResolvedValue([
        { address: '93.184.216.34', family: 4 },
        { address, family: address.includes(':') ? 6 : 4 },
      ]);
      await expect(
        resolveReplayDestination({ ...listener, targetUrl: 'https://public.example' }),
      ).rejects.toThrow('blocked address');
    },
  );

  it('pins lookup to the validated address and checks the actual peer and port', async () => {
    lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);
    lookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    const target = await resolveReplayDestination({
      ...listener,
      targetUrl: 'https://public.example',
    });
    const callback = vi.fn();
    target.lookup('public.example', { family: 4 }, callback);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    target.lookup('public.example', { all: true }, callback);
    expect(callback).toHaveBeenLastCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(target.matches({ remoteAddress: '::ffff:93.184.216.34', remotePort: 443 })).toBe(true);
    expect(target.matches({ remoteAddress: '127.0.0.1', remotePort: 443 })).toBe(false);
    expect(target.matches({ remoteAddress: '93.184.216.34', remotePort: 80 })).toBe(false);
    expect(target.matches({ remoteAddress: undefined, remotePort: 443 })).toBe(false);
    expect(target.matches({ remoteAddress: 'fe80::1%en0', remotePort: 443 })).toBe(false);
    await expect(
      resolveReplayDestination({ ...listener, targetUrl: 'https://public.example' }),
    ).rejects.toThrow('blocked address');
  });

  it('accepts only same-origin HTTP(S) redirect references', () => {
    const target = new URL('https://public.example/api');
    expect(isSafeReplayRedirect(target, '/another')).toBe(true);
    expect(isSafeReplayRedirect(target, '/a%20path')).toBe(true);
    expect(isSafeReplayRedirect(target, 'https://PUBLIC.example:443/other')).toBe(true);
    for (const location of [
      'http://public.example/',
      'https://public.example:444/',
      '//other.example/',
      'http://169.254.169.254/',
      'https://user:password@public.example/',
      'blob:https://public.example/test',
      'http://[',
      'javascript:void(0)',
      '',
      ' ',
      '/unescaped space',
      '/line-break\n',
      '/windows\\path',
    ])
      expect(isSafeReplayRedirect(target, location), location).toBe(false);
  });
});
