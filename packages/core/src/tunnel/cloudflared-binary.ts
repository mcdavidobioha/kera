import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const executableName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

export const unavailableMessage =
  'Kera could not find or download cloudflared. Check internet access to GitHub and write access to KERA_DATA_DIR, or set KERA_CLOUDFLARED_PATH to an existing executable.';

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function cloudflaredEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(TUNNEL_|CLOUDFLARED_|NO_TLS_VERIFY$)/i.test(name),
    ),
  );
}

export async function resolveCloudflared(dataDir: string, signal: AbortSignal): Promise<string> {
  const override = process.env.KERA_CLOUDFLARED_PATH;
  if (override !== undefined) {
    const path = resolve(override);
    if (override && isExecutable(path)) return path;
    throw new Error(
      'Set KERA_CLOUDFLARED_PATH to an executable file or unset it to use automatic resolution.',
    );
  }

  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    const path = resolve(directory);
    // npm and pnpm add dependency shims here; the wrapper is not a system native binary.
    if (basename(path) === '.bin' && basename(dirname(path)) === 'node_modules') continue;
    const candidate = join(path, executableName);
    if (isExecutable(candidate)) return candidate;
  }

  const cached = join(dataDir, executableName);
  try {
    const wrapper = require.resolve('cloudflared/lib/cloudflared.js');
    const env = cloudflaredEnvironment();
    const options = {
      env,
      signal,
      killSignal: 'SIGKILL',
      windowsHide: true,
      maxBuffer: 64 * 1024,
    } as const;
    // The wrapper's `bin` command prints its exported path. Capture it and all installer output.
    const { stdout } = await execFileAsync(process.execPath, [wrapper, 'bin'], {
      ...options,
      timeout: 5000,
    });
    const bundled = stdout.trimEnd();
    if (isAbsolute(bundled) && isExecutable(bundled)) return bundled;

    if (!isExecutable(cached)) {
      // The npm install directory can be read-only; Kera's validated data directory is writable.
      await execFileAsync(process.execPath, [wrapper, 'bin', 'install'], {
        ...options,
        env: { ...env, CLOUDFLARED_BIN: cached },
        timeout: 60_000,
      });
      if (!isExecutable(cached)) throw new Error('The installer did not leave an executable.');
    }
    return cached;
  } catch {
    signal.throwIfAborted();
    // Another process may have finished preparing the shared cache.
    if (isExecutable(cached)) return cached;
    throw new Error(unavailableMessage);
  }
}
