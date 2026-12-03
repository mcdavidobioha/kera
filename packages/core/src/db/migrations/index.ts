import type { Database } from 'better-sqlite3';
import { createRequests } from './001-requests.js';
import { addFlagged } from './002-flagged.js';

const migrations = [createRequests, addFlagged];

export function migrate(database: Database): void {
  if (readVersion(database) === migrations.length) return;

  database
    .transaction(() => {
      const version = readVersion(database);
      for (const [offset, migration] of migrations.slice(version).entries()) {
        database.exec(migration);
        database.pragma(`user_version = ${String(version + offset + 1)}`);
      }
    })
    .immediate();
}

function readVersion(database: Database): number {
  const version = database.pragma('user_version', { simple: true });
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new Error('Invalid Kera traffic database schema version.');
  }
  if (version > migrations.length) {
    throw new Error('This traffic database requires a newer version of Kera.');
  }
  return version;
}
