import type { Database, Statement, Transaction } from 'better-sqlite3';
import { z } from 'zod';
import { isIncompleteRequestBody } from '../capture/request-body.js';
import { searchableRequestBody } from '../compression/compress-request.js';
import {
  headerJsonSchema,
  requestIdSchema,
  requestRecordSchema,
  statusSchema,
  storedRequestSchema,
  storedSummarySchema,
  type RequestRecord,
  type StoredRequest,
  type StoredSummary,
} from './request-record.js';

const insertSql = `
  INSERT INTO requests (
    id, timestamp, method, path, raw_query, provider, event_type,
    request_headers_json, request_body, request_body_size, request_body_truncated,
    response_status, response_headers_json, response_body, response_body_size,
    response_body_truncated, duration_ms, error_message, replayed_from_id
  ) VALUES (
    @id, @timestamp, @method, @path, @rawQuery, @provider, @eventType,
    @requestHeaders, @requestBody, @requestBodySize, @requestBodyTruncated,
    @responseStatus, @responseHeaders, @responseBody, @responseBodySize,
    @responseBodyTruncated, @durationMs, @errorMessage, @replayedFromId
  )
`;

const summaryColumns = `
  id, timestamp, method, path, raw_query AS rawQuery, provider, event_type AS eventType,
  request_body_size AS requestBodySize, request_body_truncated AS requestBodyTruncated,
  response_status AS responseStatus, response_body_size AS responseBodySize,
  response_body_truncated AS responseBodyTruncated, duration_ms AS durationMs,
  error_message AS errorMessage, replayed_from_id AS replayedFromId, flagged
`;

const listOptionsSchema = z
  .object({
    limit: z.number().int().positive().default(100),
    status: statusSchema.nullable().optional(),
    statusFamily: z.number().int().min(1).max(5).optional(),
    failed: z.boolean().optional(),
    provider: z.string().optional(),
    method: z.string().min(1).optional(),
    sinceMinutes: z
      .number()
      .int()
      .min(0)
      .max(Math.floor(Number.MAX_SAFE_INTEGER / 60_000))
      .optional(),
    pathContains: z.string().optional(),
    search: z.string().optional(),
    searchBody: z.boolean().optional(),
    replays: z.boolean().optional(),
    flaggedFirst: z.boolean().optional(),
    before: z
      .object({ timestamp: z.number().int().nonnegative(), id: requestIdSchema })
      .strict()
      .optional(),
  })
  .strict()
  .refine((options) => !(options.flaggedFirst && options.before), {
    error: 'flaggedFirst cannot be combined with a before cursor.',
  });

export type ListRequestOptions = z.input<typeof listOptionsSchema>;

const retentionLimit = z.number().int().positive();
export const ageInMinutesSchema = z
  .number()
  .int()
  .min(0)
  .max(Math.floor(Number.MAX_SAFE_INTEGER / 60_000));

export class RequestRepository {
  readonly #limit: number;
  readonly #prune: Statement<[number]>;
  readonly #insertAndPrune: Transaction<(row: ReturnType<typeof encodeRecord>) => void>;
  readonly #trafficVersion: Statement<[], { version: number; changes: number }>;
  readonly #captureListeners = new Set<() => void>();

  constructor(
    private readonly database: Database,
    maxStoredRequests: number,
  ) {
    this.#limit = retentionLimit.parse(maxStoredRequests);
    database.function(
      'kera_body_matches',
      { deterministic: true },
      (body: unknown, headers: unknown, error: unknown, search: unknown) => {
        const parsed = headerJsonSchema.safeParse(headers);
        if (!Buffer.isBuffer(body) || typeof search !== 'string' || !parsed.success) return 0;
        if (
          isIncompleteRequestBody({
            requestBody: body,
            requestBodySize: body.byteLength,
            requestBodyTruncated: false,
            errorMessage: typeof error === 'string' ? error : null,
            requestHeaders: parsed.data,
          })
        )
          return 0;
        return Number(
          searchableRequestBody({
            bytes: body,
            size: body.byteLength,
            captureTruncated: false,
            headers: parsed.data,
          })
            .toLowerCase()
            .includes(search),
        );
      },
    );
    this.#trafficVersion = database.prepare(
      'SELECT data_version AS version, total_changes() AS changes FROM pragma_data_version',
    );
    this.#prune = database.prepare<[number]>(`
      DELETE FROM requests WHERE rowid IN (
        SELECT rowid FROM requests ORDER BY timestamp DESC, rowid DESC LIMIT -1 OFFSET ?
      )
    `);
    const insert = database.prepare<ReturnType<typeof encodeRecord>>(insertSql);
    this.#insertAndPrune = database.transaction((row: ReturnType<typeof encodeRecord>) => {
      insert.run(row);
      this.#prune.run(this.#limit);
    });
  }

  insert(record: RequestRecord): void {
    this.#insertAndPrune.immediate(encodeRecord(record));
    for (const listener of this.#captureListeners) {
      try {
        listener();
      } catch {
        console.error('Kera could not notify a listener about a stored capture.');
      }
    }
  }

  subscribeToCaptures(listener: () => void): () => void {
    this.#captureListeners.add(listener);
    return () => {
      this.#captureListeners.delete(listener);
    };
  }

  getTrafficVersion(): string {
    // data_version detects other connections' commits; total_changes detects our own writes.
    const revision = this.#trafficVersion.get();
    if (!revision) throw new Error('Could not read the SQLite traffic version.');
    return `${String(revision.version)}:${String(revision.changes)}`;
  }

  getById(id: string): StoredRequest | undefined {
    const row = this.database
      .prepare<[string]>(
        `
      SELECT ${summaryColumns},
        request_headers_json AS requestHeaders, request_body AS requestBody,
        response_headers_json AS responseHeaders, response_body AS responseBody
      FROM requests WHERE id = ?
    `,
      )
      .get(requestIdSchema.parse(id));
    return row === undefined ? undefined : parseStored(storedRequestSchema, row);
  }

  listSummaries(options: ListRequestOptions = {}): StoredSummary[] {
    const filters = listOptionsSchema.parse(options);
    const conditions: string[] = [];
    const values: (number | string | null)[] = [];
    if (filters.status !== undefined) {
      conditions.push('response_status IS ?');
      values.push(filters.status);
    }
    if (filters.statusFamily !== undefined) {
      conditions.push('response_status BETWEEN ? AND ?');
      values.push(filters.statusFamily * 100, filters.statusFamily * 100 + 99);
    }
    if (filters.failed) {
      conditions.push('(response_status >= 400 OR error_message IS NOT NULL)');
    }
    if (filters.provider !== undefined) {
      conditions.push('provider = ?');
      values.push(filters.provider);
    }
    if (filters.method !== undefined) {
      conditions.push('method = ?');
      values.push(filters.method.toUpperCase());
    }
    if (filters.sinceMinutes !== undefined) {
      conditions.push('timestamp >= ?');
      values.push(Date.now() - filters.sinceMinutes * 60_000);
    }
    if (filters.pathContains !== undefined) {
      conditions.push('instr(path, ?) > 0');
      values.push(filters.pathContains);
    }
    if (filters.replays) conditions.push('replayed_from_id IS NOT NULL');
    if (filters.before) {
      // An unknown cursor id sorts before every row at the same timestamp, so the page ends there.
      conditions.push(
        '(timestamp < ? OR (timestamp = ? AND rowid < COALESCE((SELECT rowid FROM requests WHERE id = ?), -1)))',
      );
      values.push(filters.before.timestamp, filters.before.timestamp, filters.before.id);
    }
    if (filters.search !== undefined) {
      const bodyMatch = filters.searchBody
        ? `OR CASE WHEN length(request_body) = request_body_size
            AND request_body_size BETWEEN 1 AND 65536 AND request_body_truncated = 0
            THEN kera_body_matches(request_body, request_headers_json, error_message, ?) ELSE 0 END`
        : '';
      conditions.push(
        `(instr(lower(id), ?) > 0 OR instr(lower(method), ?) > 0 OR instr(lower(path), ?) > 0
          OR instr(lower(provider), ?) > 0 OR instr(lower(event_type), ?) > 0 ${bodyMatch})`,
      );
      const search = filters.search.toLowerCase();
      values.push(search, search, search, search, search);
      if (filters.searchBody) values.push(search);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    return this.database
      .prepare<(number | string | null)[]>(
        `
      SELECT ${summaryColumns} FROM requests ${where}
      ORDER BY ${filters.flaggedFirst ? 'flagged DESC, ' : ''}timestamp DESC, rowid DESC LIMIT ?
    `,
      )
      .all(...values, filters.limit)
      .map((row) => parseStored(storedSummarySchema, row));
  }

  setFlagged(id: string, flagged: boolean): boolean {
    return (
      this.database
        .prepare<[number, string]>('UPDATE requests SET flagged = ? WHERE id = ?')
        .run(Number(flagged), requestIdSchema.parse(id)).changes > 0
    );
  }

  count(): number {
    const row = this.database.prepare('SELECT COUNT(*) AS total FROM requests').get();
    return z.object({ total: z.number().int() }).parse(row).total;
  }

  countFlagged(): number {
    const row = this.database
      .prepare('SELECT COUNT(*) AS total FROM requests WHERE flagged = 1')
      .get();
    return z.object({ total: z.number().int() }).parse(row).total;
  }

  deleteById(id: string): boolean {
    return (
      this.database
        .prepare<[string]>('DELETE FROM requests WHERE id = ?')
        .run(requestIdSchema.parse(id)).changes > 0
    );
  }

  deleteAll(): number {
    return this.database.prepare('DELETE FROM requests').run().changes;
  }

  deleteOlderThan(minutes: number): number {
    const cutoff = Date.now() - ageInMinutesSchema.parse(minutes) * 60_000;
    return this.database.prepare<[number]>('DELETE FROM requests WHERE timestamp < ?').run(cutoff)
      .changes;
  }

  prune(): number {
    return this.#prune.run(this.#limit).changes;
  }
}

function encodeRecord(record: RequestRecord) {
  const parsed = requestRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw new Error(
      `Invalid request record: ${String(parsed.error.issues[0]?.path[0] ?? 'record')}.`,
    );
  }
  const value = parsed.data;
  return {
    ...value,
    requestHeaders: JSON.stringify(value.requestHeaders),
    requestBody: value.requestBody === null ? null : Buffer.from(value.requestBody),
    requestBodyTruncated: Number(value.requestBodyTruncated),
    responseHeaders: value.responseHeaders === null ? null : JSON.stringify(value.responseHeaders),
    responseBody: value.responseBody === null ? null : Buffer.from(value.responseBody),
    responseBodyTruncated: Number(value.responseBodyTruncated),
  };
}

function parseStored<T>(schema: z.ZodType<T>, row: unknown): T {
  const parsed = schema.safeParse(row);
  if (!parsed.success) {
    throw new Error(
      `Invalid data in the Kera traffic database: ${String(parsed.error.issues[0]?.path[0] ?? 'row')}.`,
    );
  }
  return parsed.data;
}
