import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { listRuntimeLaunches } from '@kera-internal/core';
import { gt, valid } from 'semver';
import { CliError, parseCommand } from '../input.js';
import { write } from '../output.js';

const registryUrl = 'https://registry.npmjs.org/kera-terminal/latest';
const timeoutMs = 5000;
const packageSpec = 'kera-terminal@latest';
const globalInstallCommand = `npm install -g ${packageSpec}`;
const exec = promisify(execFile);

export async function update(args: string[], current: string): Promise<void> {
  const { values } = parseCommand(args, {
    check: { type: 'boolean' },
    yes: { type: 'boolean' },
  });

  const latest = await latestVersion();
  const available = gt(latest, current);
  if (values.check) {
    const status = available ? 'Update available' : 'No update available';
    write(`${status}: current v${current}, latest v${latest}.`);
    return;
  }
  if (!available) {
    write(`kera-terminal is already up to date (v${current})`);
    return;
  }

  const executable = process.argv[1] ?? '';
  const entrypoint = await realpath(executable).catch(() => executable);
  const installation = await npmGlobalInstallation(entrypoint);
  if (!installation) {
    write(`Update available (v${current} → v${latest}). Run: ${manualCommand(entrypoint)}`);
    return;
  }
  if (!values.yes && !(await confirmUpgrade(current, latest))) {
    write('Update cancelled.');
    return;
  }

  try {
    await npm(['install', '-g', packageSpec]);
  } catch {
    throw new CliError(`npm could not update kera-terminal. Try running: ${globalInstallCommand}`);
  }
  const installed = await installedVersion(installation);
  if (!installed || !gt(installed, current)) {
    throw new CliError(
      'npm finished, but the updated version could not be verified. Run kera --version.',
    );
  }
  write(`Updated kera-terminal to v${installed}.`);
  const running = await listRuntimeLaunches().catch(() => []);
  write(
    running.length
      ? `${String(running.length)} Kera instance(s) are still running the old version. Run kera restart --all to use the new one.`
      : 'Start kera listen or kera ui again to use the new version.',
  );
}

async function latestVersion(): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(registryUrl, { signal, redirect: 'error' });
    if (!response.ok) {
      throw new CliError(
        `The npm registry returned HTTP ${String(response.status)}. Try again later.`,
      );
    }
    const version = packageVersion(await response.json());
    if (!version) throw new CliError('The npm registry returned an invalid kera-terminal version.');
    return version;
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (signal.aborted) throw new CliError('The npm update check timed out. Try again.');
    if (error instanceof SyntaxError) {
      throw new CliError('The npm registry returned invalid JSON. Try again later.');
    }
    throw new CliError(
      'Could not reach the npm registry. Check your internet connection and try again.',
    );
  }
}

function packageVersion(metadata: unknown): string | undefined {
  if (
    typeof metadata === 'object' &&
    metadata !== null &&
    'version' in metadata &&
    typeof metadata.version === 'string' &&
    /^\d/.test(metadata.version) &&
    metadata.version === metadata.version.trim() &&
    valid(metadata.version)
  ) {
    return metadata.version;
  }
}

async function installedVersion(installation: string): Promise<string | undefined> {
  try {
    return packageVersion(JSON.parse(await readFile(join(installation, 'package.json'), 'utf8')));
  } catch {
    // Report an unverified install without exposing local paths or npm output.
    return undefined;
  }
}

async function npmGlobalInstallation(entrypoint: string): Promise<string | undefined> {
  try {
    const { stdout } = await npm(['root', '-g'], timeoutMs);
    const root = stdout.trim();
    if (!isAbsolute(root)) return;
    const installation = join(await realpath(root), 'kera-terminal');
    // A linked checkout or a package-manager cache is not an npm global install to replace.
    if (entrypoint === join(installation, 'dist', 'index.js')) return installation;
  } catch {
    // Fall back to a manual command when npm's global installation cannot be verified.
    return undefined;
  }
}

function npm(args: string[], timeout?: number) {
  return process.platform === 'win32'
    ? exec('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd: dirname(process.execPath), timeout })
    : exec('npm', args, { timeout });
}

function manualCommand(entrypoint: string): string {
  const location = entrypoint.replaceAll('\\', '/');
  const manager = process.env.npm_config_user_agent?.split('/')[0];
  if (location.includes('/_npx/')) return `npx --yes --package=${packageSpec} -- kera`;
  if (location.includes('/.pnpm/') || manager === 'pnpm') {
    if (location.includes('/dlx/')) return `pnpm --package=${packageSpec} dlx kera`;
    return location.includes('/global/') ? `pnpm add -g ${packageSpec}` : `pnpm add ${packageSpec}`;
  }
  if (location.includes('/.yarn/') || /\/yarn\/.*global\//i.test(location) || manager === 'yarn') {
    if (/\/dlx[-/]/.test(location)) return `yarn dlx -p ${packageSpec} kera`;
    return location.includes('/global/')
      ? `yarn global add ${packageSpec}`
      : `yarn add ${packageSpec}`;
  }
  return location.includes('/node_modules/') ? `npm install ${packageSpec}` : globalInstallCommand;
}

async function confirmUpgrade(current: string, latest: string): Promise<boolean> {
  if (!process.stdin.isTTY)
    throw new CliError('Use --yes to update kera-terminal without a terminal.');
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const closed = new Promise<string>((resolve) => {
      prompt.once('close', () => {
        resolve('');
      });
    });
    const response = await Promise.race([
      prompt.question(`Update kera-terminal from v${current} to v${latest}? [y/N] `),
      closed,
    ]);
    return /^y(?:es)?$/i.test(response.trim());
  } finally {
    prompt.close();
  }
}
