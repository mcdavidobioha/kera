import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  openDatabase,
  RequestRepository,
  type RequestRecord,
} from '../../packages/mcp/src/index.js';

let dataDir: string;
const openConnections = new Set<Database.Database>();

function connect(): Database.Database {
  const database = openDatabase(dataDir);
  openConnections.add(database);
  return database;
}

function record(id: string, changes: Partial<RequestRecord> = {}): RequestRecord {
  return {
    id,
    timestamp: 1_700_000_000_000,
    method: 'POST',
    path: '/hooks/example',
    rawQuery: 'value=%2b&value=%20',
    provider: 'github',
    eventType: 'push',
    requestHeaders: {},
    requestBody: null,
    requestBodySize: 0,
    requestBodyTruncated: false,
    responseStatus: 200,
    responseHeaders: {},
    responseBody: null,
    responseBodySize: 0,
    responseBodyTruncated: false,
    durationMs: 11,
    errorMessage: null,
    replayedFromId: null,
    ...changes,
  };
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-db-'));
});

afterEach(() => {
  for (const database of openConnections) if (database.open) database.close();
  openConnections.clear();
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('SQLite traffic database', () => {
  it('rejects an empty data directory instead of opening a database in the working directory', () => {
    expect(() => openDatabase('')).toThrow('nonempty directory path');
  });

  it('migrates an empty database, enables WAL, and keeps metadata on reopen', () => {
    const database = connect();
    expect(database.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(database.pragma('user_version', { simple: true })).toBe(2);
    expect(
      database
        .prepare(
          `
      SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'requests_%' ORDER BY name
    `,
        )
        .pluck()
        .all(),
    ).toEqual([
      'requests_path_idx',
      'requests_provider_idx',
      'requests_response_status_idx',
      'requests_timestamp_idx',
    ]);
    new RequestRepository(database, 10).insert(record('before-reopen'));
    database.close();

    const reopened = connect();
    expect(reopened.pragma('user_version', { simple: true })).toBe(2);
    expect(new RequestRepository(reopened, 10).getById('before-reopen')).toEqual({
      ...record('before-reopen'),
      flagged: false,
    });
  });

  it.skipIf(process.platform === 'win32')('keeps the database and WAL files private', () => {
    const database = connect();
    new RequestRepository(database, 10).insert(record('permissions'));
    for (const file of ['traffic.db', 'traffic.db-wal', 'traffic.db-shm']) {
      expect(statSync(join(dataDir, file)).mode & 0o777).toBe(0o600);
    }

    const databaseFiles = ['traffic.db', 'traffic.db-wal', 'traffic.db-shm'].map((file) =>
      join(dataDir, file),
    );
    for (const file of databaseFiles) chmodSync(file, 0o644);
    const reopened = connect();
    for (const file of databaseFiles) expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(new RequestRepository(reopened, 10).getById('permissions')).toEqual({
      ...record('permissions'),
      flagged: false,
    });
  });

  it('opens an up-to-date database while another connection has a write transaction', () => {
    const writer = connect();
    writer.exec('BEGIN IMMEDIATE');
    try {
      const reader = connect();
      expect(reader.pragma('user_version', { simple: true })).toBe(2);
      expect(new RequestRepository(reader, 10).listSummaries()).toEqual([]);
    } finally {
      writer.exec('ROLLBACK');
    }
  });

  it('rolls back the schema and version when the initial migration fails', () => {
    const path = join(dataDir, 'traffic.db');
    const existing = new Database(path);
    openConnections.add(existing);
    existing.exec(`
      CREATE TABLE existing_metadata (path TEXT);
      CREATE INDEX requests_path_idx ON existing_metadata (path);
    `);

    expect(() => connect()).toThrow('already exists');
    expect(existing.pragma('user_version', { simple: true })).toBe(0);
    expect(
      existing.prepare("SELECT name FROM sqlite_schema WHERE name = 'requests'").get(),
    ).toBeUndefined();
  });

  it('rejects a database with a newer schema version', () => {
    const database = connect();
    database.pragma('user_version = 3');
    database.close();
    expect(() => connect()).toThrow('requires a newer version');
  });

  it.skipIf(process.platform === 'win32')('does not open a symbolic link as the database', () => {
    const otherFile = join(dataDir, 'other-file');
    writeFileSync(otherFile, 'not a database');
    symlinkSync(otherFile, join(dataDir, 'traffic.db'));
    expect(() => connect()).toThrow('symbolic link');
    expect(readFileSync(otherFile, 'utf8')).toBe('not a database');
  });
});

describe('RequestRepository', () => {
  it('round-trips binary views, raw query strings, and multi-value headers across a reopen', () => {
    const requestBody = Uint8Array.of(9, 0xff, 0x00, 0x80, 9).subarray(1, 4);
    const responseBody = Buffer.from([0xfe, 0x00, 0xc0]);
    const database = connect();
    const repository = new RequestRepository(database, 10);
    const item = record('binary', {
      requestHeaders: {
        'Content-Type': 'application/octet-stream',
        RePeAt: 'one',
        repeat: ['two'],
      },
      requestBody,
      requestBodySize: 8,
      requestBodyTruncated: true,
      responseHeaders: { 'Set-Cookie': ['a=1', 'b=2'] },
      responseBody,
      responseBodySize: responseBody.length,
    });
    repository.insert(item);
    expect(
      database
        .prepare<[string]>(
          `SELECT request_headers_json, response_headers_json,
             typeof(request_body) AS request_type, typeof(response_body) AS response_type,
             request_body_size, request_body_truncated
           FROM requests WHERE id = ?`,
        )
        .get(item.id),
    ).toEqual({
      request_headers_json: '{"content-type":"application/octet-stream","repeat":["one","two"]}',
      response_headers_json: '{"set-cookie":["a=1","b=2"]}',
      request_type: 'blob',
      response_type: 'blob',
      request_body_size: 8,
      request_body_truncated: 1,
    });
    database.close();

    const stored = new RequestRepository(connect(), 10).getById(item.id);
    expect(stored).toEqual({
      ...item,
      flagged: false,
      requestBody: Buffer.from(requestBody),
      requestHeaders: { 'content-type': 'application/octet-stream', repeat: ['one', 'two'] },
      responseHeaders: { 'set-cookie': ['a=1', 'b=2'] },
    });
  });

  it('pages with a keyset cursor in timestamp and rowid order', () => {
    const repository = new RequestRepository(connect(), 10);
    const timestamps = { a: 1000, b: 2000, c: 2000, d: 3000, e: 3000 };
    for (const [id, timestamp] of Object.entries(timestamps)) {
      repository.insert(record(id, { timestamp }));
    }
    const walked: string[] = [];
    let before: { timestamp: number; id: string } | undefined;
    for (let pages = 0; pages < 5; pages += 1) {
      const page = repository.listSummaries({ limit: 2, ...(before ? { before } : {}) });
      if (page.length === 0) break;
      walked.push(...page.map(({ id }) => id));
      const last = page[page.length - 1];
      before = last ? { timestamp: last.timestamp, id: last.id } : undefined;
    }
    expect(walked).toEqual(['e', 'd', 'c', 'b', 'a']);
  });

  it('returns nothing older than an unknown cursor id at the same timestamp', () => {
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('only', { timestamp: 1000 }));
    expect(repository.listSummaries({ before: { timestamp: 1000, id: 'missing-id' } })).toEqual([]);
  });

  it('counts stored captures', () => {
    const repository = new RequestRepository(connect(), 10);
    expect(repository.count()).toBe(0);
    for (const id of ['a', 'b', 'c', 'd', 'e']) repository.insert(record(id));
    expect(repository.count()).toBe(5);
  });

  it('lists compact summaries with composable filters and no header or body fields', () => {
    const database = connect();
    const repository = new RequestRepository(database, 10);
    repository.insert(record('first', { responseStatus: 204, path: '/hooks/first%value' }));
    repository.insert(record('second', { responseStatus: 204, path: '/hooks/second_value' }));
    repository.insert(
      record('failure', {
        provider: 'stripe',
        responseStatus: null,
        responseHeaders: null,
        errorMessage: 'No upstream response',
      }),
    );

    const prepare = vi.spyOn(database, 'prepare');
    expect(repository.listSummaries({ limit: 1 }).map(({ id }) => id)).toEqual(['failure']);
    const [summary] = repository.listSummaries({
      status: 204,
      provider: 'github',
      pathContains: '%value',
    });
    expect(summary?.id).toBe('first');
    expect(summary).not.toHaveProperty('requestBody');
    expect(summary).not.toHaveProperty('responseBody');
    expect(summary).not.toHaveProperty('requestHeaders');
    expect(repository.listSummaries({ status: null }).map(({ id }) => id)).toEqual(['failure']);
    expect(prepare.mock.calls).toHaveLength(3);
    for (const [sql] of prepare.mock.calls) {
      expect(sql).not.toMatch(
        /\b(?:request_body|response_body|request_headers_json|response_headers_json)\b|SELECT\s+\*/i,
      );
    }
  });

  it('rejects metadata that disagrees with captured bytes on insert or read', () => {
    const database = connect();
    const repository = new RequestRepository(database, 10);
    expect(() => {
      repository.insert(record('bad-size', { requestBody: Uint8Array.of(1), requestBodySize: 0 }));
    }).toThrow('requestBody');
    expect(() => {
      repository.insert(
        record('bad-flag', { responseBody: Buffer.from([1]), responseBodySize: 2 }),
      );
    }).toThrow('responseBody');

    repository.insert(record('valid', { responseBody: Buffer.from([1]), responseBodySize: 1 }));
    database.prepare('UPDATE requests SET response_body_truncated = 1 WHERE id = ?').run('valid');
    expect(() => repository.getById('valid')).toThrow('responseBody');
  });

  it('rejects invalid HTTP header data on insert and read', () => {
    const database = connect();
    const repository = new RequestRepository(database, 10);
    expect(() => {
      repository.insert(record('invalid', { requestHeaders: { x: 'line\r\nbreak' } }));
    }).toThrow('requestHeaders');
    repository.insert(record('valid'));
    database
      .prepare('UPDATE requests SET request_headers_json = ? WHERE id = ?')
      .run('{"set-cookie":17}', 'valid');
    expect(() => repository.getById('valid')).toThrow('Invalid data in the Kera traffic database');
    expect(repository.listSummaries().map(({ id }) => id)).toEqual(['valid']);
  });

  it('retains the most recent rows, counting failures and breaking timestamp ties by insertion', () => {
    const database = connect();
    const repository = new RequestRepository(database, 2);
    repository.insert(record('old'));
    repository.insert(record('failed', { responseStatus: null, errorMessage: 'No response' }));
    repository.insert(record('new'));
    repository.insert(record('older', { timestamp: 0 }));
    expect(repository.getById('old')).toBeUndefined();
    expect(repository.getById('older')).toBeUndefined();
    expect(repository.listSummaries().map(({ id }) => id)).toEqual(['new', 'failed']);

    expect(new RequestRepository(database, 1).prune()).toBe(1);
    expect(repository.listSummaries().map(({ id }) => id)).toEqual(['new']);
  });

  it('rolls back insertion if pruning cannot complete', () => {
    const database = connect();
    const repository = new RequestRepository(database, 1);
    repository.insert(record('kept'));
    const listener = vi.fn();
    repository.subscribeToCaptures(listener);
    database.exec(`
      CREATE TRIGGER block_prune BEFORE DELETE ON requests
      BEGIN
        SELECT RAISE(ABORT, 'prune failed');
      END
    `);
    expect(() => {
      repository.insert(record('rolled-back'));
    }).toThrow('prune failed');
    expect(repository.listSummaries().map(({ id }) => id)).toEqual(['kept']);
    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies capture listeners after the insert is visible on another connection', () => {
    const repository = new RequestRepository(connect(), 10);
    const reader = new RequestRepository(connect(), 10);
    const seen: string[][] = [];
    const unsubscribe = repository.subscribeToCaptures(() => {
      seen.push(reader.listSummaries().map(({ id }) => id));
    });

    repository.insert(record('first'));
    unsubscribe();
    repository.insert(record('second'));

    expect(seen).toEqual([['first']]);
  });

  it('deletes strictly older rows and returns counts for both deletion modes', () => {
    vi.spyOn(Date, 'now').mockReturnValue(120_000);
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('older', { timestamp: 59_999 }));
    repository.insert(record('at-cutoff', { timestamp: 60_000 }));
    repository.insert(record('newer', { timestamp: 60_001 }));
    expect(repository.deleteOlderThan(1)).toBe(1);
    expect(repository.listSummaries().map(({ id }) => id)).toEqual(['newer', 'at-cutoff']);
    expect(repository.deleteAll()).toBe(2);
    expect(repository.listSummaries()).toEqual([]);
  });
});

describe('single-capture deletion and recency filters', () => {
  it('deletes exactly one capture and reports a missing id', () => {
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('keep'));
    repository.insert(record('drop'));
    expect(repository.deleteById('drop')).toBe(true);
    expect(repository.deleteById('drop')).toBe(false);
    expect(repository.listSummaries().map(({ id }) => id)).toEqual(['keep']);
    expect(() => repository.deleteById('')).toThrow();
  });

  it('filters by exact method ignoring case and by age window', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_120_000);
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('old-post', { timestamp: 1_700_000_000_000 }));
    repository.insert(record('new-get', { method: 'GET', timestamp: 1_700_000_100_000 }));
    repository.insert(record('new-post', { timestamp: 1_700_000_110_000 }));
    const ids = (filters: Parameters<RequestRepository['listSummaries']>[0]) =>
      repository.listSummaries(filters).map(({ id }) => id);
    expect(ids({ method: 'get' })).toEqual(['new-get']);
    expect(ids({ method: 'POST' })).toEqual(['new-post', 'old-post']);
    expect(ids({ sinceMinutes: 1 })).toEqual(['new-post', 'new-get']);
    expect(ids({ sinceMinutes: 1, method: 'post' })).toEqual(['new-post']);
    expect(() => repository.listSummaries({ sinceMinutes: -1 })).toThrow();
  });
});

describe('capture flags', () => {
  const ids = (repository: RequestRepository, options = {}) =>
    repository.listSummaries(options).map(({ id }) => id);

  it('flags and unflags a capture, idempotently', () => {
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('a'));
    repository.insert(record('b'));
    expect(repository.setFlagged('a', true)).toBe(true);
    expect(repository.setFlagged('a', true)).toBe(true);
    expect(repository.getById('a')?.flagged).toBe(true);
    expect(repository.getById('b')?.flagged).toBe(false);
    expect(repository.setFlagged('a', false)).toBe(true);
    expect(repository.getById('a')?.flagged).toBe(false);
  });

  it('counts flagged captures', () => {
    const repository = new RequestRepository(connect(), 10);
    expect(repository.countFlagged()).toBe(0);
    for (const id of ['a', 'b', 'c']) repository.insert(record(id));
    repository.setFlagged('a', true);
    repository.setFlagged('b', true);
    expect(repository.countFlagged()).toBe(2);
    repository.setFlagged('a', false);
    expect(repository.countFlagged()).toBe(1);
    repository.deleteAll();
    expect(repository.countFlagged()).toBe(0);
  });

  it('reports a missing id without creating a flag', () => {
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('a'));
    expect(repository.setFlagged('missing', true)).toBe(false);
    expect(repository.listSummaries().every(({ flagged }) => !flagged)).toBe(true);
  });

  it('lists flagged captures first only when asked', () => {
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('old', { timestamp: 1 }));
    repository.insert(record('mid', { timestamp: 2 }));
    repository.insert(record('new', { timestamp: 3 }));
    repository.setFlagged('old', true);
    expect(ids(repository)).toEqual(['new', 'mid', 'old']);
    expect(ids(repository, { flaggedFirst: true })).toEqual(['old', 'new', 'mid']);
    expect(repository.listSummaries({ flaggedFirst: true })[0]?.flagged).toBe(true);
  });

  it('rejects flaggedFirst together with a before cursor', () => {
    const repository = new RequestRepository(connect(), 10);
    expect(() =>
      repository.listSummaries({ flaggedFirst: true, before: { timestamp: 5, id: 'x' } }),
    ).toThrow();
  });

  it('clears flags when captures are deleted or pruned', () => {
    vi.spyOn(Date, 'now').mockReturnValue(120_000);
    const repository = new RequestRepository(connect(), 2);
    repository.insert(record('old', { timestamp: 1 }));
    repository.setFlagged('old', true);
    repository.insert(record('b', { timestamp: 2 }));
    repository.insert(record('c', { timestamp: 3 }));
    expect(repository.getById('old')).toBeUndefined();

    repository.setFlagged('b', true);
    repository.deleteOlderThan(1);
    expect(repository.listSummaries().some(({ flagged }) => flagged)).toBe(false);

    repository.setFlagged('c', true);
    repository.deleteAll();
    repository.insert(record('d'));
    expect(repository.listSummaries().some(({ flagged }) => flagged)).toBe(false);
  });

  it('starts new captures unflagged, including a record sharing an old id', () => {
    const repository = new RequestRepository(connect(), 10);
    repository.insert(record('again'));
    repository.setFlagged('again', true);
    repository.deleteAll();
    repository.insert(record('again'));
    expect(repository.getById('again')?.flagged).toBe(false);
  });

  it('migrates an existing version 1 database without losing rows', () => {
    const first = connect();
    new RequestRepository(first, 10).insert(record('legacy'));
    first.pragma('wal_checkpoint(TRUNCATE)');
    first.exec('DROP INDEX IF EXISTS requests_flagged_idx');
    first.exec('ALTER TABLE requests DROP COLUMN flagged');
    first.pragma('user_version = 1');
    first.close();
    openConnections.clear();

    const reopened = connect();
    expect(reopened.pragma('user_version', { simple: true })).toBe(2);
    expect(new RequestRepository(reopened, 10).getById('legacy')?.flagged).toBe(false);
  });

  it('shows a flag written by another connection', () => {
    const writer = new RequestRepository(connect(), 10);
    const reader = new RequestRepository(connect(), 10);
    writer.insert(record('shared'));
    writer.setFlagged('shared', true);
    expect(reader.getById('shared')?.flagged).toBe(true);
    expect(reader.listSummaries({ flaggedFirst: true })[0]?.flagged).toBe(true);
  });
});
