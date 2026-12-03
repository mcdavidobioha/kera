import { spawn as nodeSpawn } from 'node:child_process';

export interface OpenBrowserOptions {
  noOpen?: boolean | undefined;
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean | undefined;
  platform?: NodeJS.Platform;
  spawn?: typeof nodeSpawn;
}

// Only an interactive terminal opens a tab, so tests, CI and the detached
// processes started by `kera restart` never do.
export function openBrowser(
  url: string,
  {
    noOpen = false,
    env = process.env,
    isTTY = process.stdout.isTTY,
    platform = process.platform,
    spawn = nodeSpawn,
  }: OpenBrowserOptions = {},
): boolean {
  if (noOpen || env.KERA_NO_OPEN === 'true' || env.CI || !isTTY) return false;
  const [command, args]: [string, string[]] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    // A missing launcher (headless or SSH sessions) must never disturb Kera.
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}
