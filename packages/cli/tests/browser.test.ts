import type { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { openBrowser } from '../src/browser.js';

function fakeSpawn() {
  const unref = vi.fn();
  const launcher = vi.fn(() => ({ on: vi.fn(), unref }));
  return { launcher: launcher as unknown as typeof spawn, calls: launcher, unref };
}
const url = 'http://127.0.0.1:4040';

describe('openBrowser', () => {
  it('opens the URL detached with the platform launcher', () => {
    for (const [platform, command, args] of [
      ['darwin', 'open', [url]],
      ['linux', 'xdg-open', [url]],
      ['win32', 'cmd', ['/c', 'start', '', url]],
    ] as const) {
      const { launcher, calls, unref } = fakeSpawn();
      expect(openBrowser(url, { platform, isTTY: true, env: {}, spawn: launcher })).toBe(true);
      expect(calls).toHaveBeenCalledWith(command, args, { stdio: 'ignore', detached: true });
      expect(unref).toHaveBeenCalledOnce();
    }
  });

  it.each([
    ['--no-open', { noOpen: true, isTTY: true, env: {} }],
    ['KERA_NO_OPEN=true', { isTTY: true, env: { KERA_NO_OPEN: 'true' } }],
    ['CI', { isTTY: true, env: { CI: 'true' } }],
    ['a non-interactive terminal', { isTTY: false, env: {} }],
  ])('does nothing with %s', (_reason, options) => {
    const { launcher, calls } = fakeSpawn();
    expect(openBrowser(url, { ...options, platform: 'darwin', spawn: launcher })).toBe(false);
    expect(calls).not.toHaveBeenCalled();
  });

  it('never throws when the launcher is missing', () => {
    const failing = vi.fn(() => {
      throw new Error('spawn xdg-open ENOENT');
    }) as unknown as typeof spawn;
    expect(openBrowser(url, { platform: 'linux', isTTY: true, env: {}, spawn: failing })).toBe(
      false,
    );
  });
});
