import { chmodSync, closeSync, fchmodSync, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ensureDataDir } from '../../config/paths.js';
import { migrate } from './migrations/index.js';

export function openDatabase(dataDir: string): Database.Database {
  const path = join(ensureDataDir(dataDir), 'traffic.db');
  secureDatabaseFile(path, true);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    secureDatabaseFile(path + suffix, false);
  }

  const database = new Database(path, { fileMustExist: true });
  try {
    migrate(database);
    if (database.pragma('journal_mode = WAL', { simple: true }) !== 'wal') {
      throw new Error('Could not enable WAL for the Kera traffic database.');
    }
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function secureDatabaseFile(path: string, create: boolean): void {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing) {
    if (create) createDatabaseFile(path);
    return;
  }
  if (!existing.isFile() || existing.nlink !== 1) {
    throw new Error(
      'Kera database files must be regular files, not symbolic links or files with extra links.',
    );
  }
  if (process.platform === 'win32' || (existing.mode & 0o7777) === 0o600) return;

  try {
    // Closing a separately opened descriptor can release SQLite's POSIX locks.
    chmodSync(path, 0o600);
  } catch (error) {
    // The last connection may remove its sidecars as it closes.
    if (create || !isFileError(error, 'ENOENT')) throw error;
  }
}

function createDatabaseFile(path: string): void {
  let file: number;
  try {
    file = openSync(path, 'wx', 0o600);
  } catch (error) {
    if (!isFileError(error, 'EEXIST')) throw error;
    secureDatabaseFile(path, false);
    return;
  }
  try {
    if (process.platform !== 'win32') fchmodSync(file, 0o600);
  } finally {
    closeSync(file);
  }
}

function isFileError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
