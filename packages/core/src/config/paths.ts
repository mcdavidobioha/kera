import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';

export const DEFAULT_DATA_DIR = '~/.kera';
export const dataDirSchema = z
  .string()
  .refine((value) => Boolean(value.trim()) && !value.includes('\0'));

export function ensureDataDir(directory: string): string {
  if (!dataDirSchema.safeParse(directory).success) {
    throw new Error('Kera dataDir must be a nonempty directory path.');
  }
  const expanded =
    directory === '~'
      ? homedir()
      : directory.startsWith('~/') || directory.startsWith(`~${sep}`)
        ? join(homedir(), directory.slice(2))
        : directory;
  const path = resolve(expanded);

  const created = mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory()) {
    throw new Error('Kera dataDir must be a directory, not a symbolic link or another file type.');
  }
  if (process.platform !== 'win32' && (stat.mode & 0o7777) !== 0o700) {
    if (!created) {
      throw new Error(
        'Kera dataDir must have permissions 0700. Choose a private directory or fix its permissions.',
      );
    }
    chmodSync(path, 0o700);
  }
  return path;
}
