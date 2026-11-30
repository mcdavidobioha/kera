import { z } from 'zod';
import {
  redactionPolicySchema,
  type KeraConfig,
  type RedactionPolicy,
} from '../../config/config.js';
import { compressRequest, type RequestInspection } from '../compression/compress-request.js';
import { requestIdSchema } from '../db/request-record.js';
import type { ListRequestOptions, RequestRepository } from '../db/request-repository.js';

const MAX_LIST_LIMIT = 1000;
const inspectOptions = z.object({ raw: z.boolean().default(false) }).strict();
const clearOptions = z.object({ olderThanMinutes: z.number().optional() }).strict();

export interface RequestListItem {
  id: string;
  timestamp: number;
  method: string;
  path: string;
  provider: string | null;
  eventType: string | null;
  responseStatus: number | null;
  durationMs: number | null;
  replayedFromId: string | null;
  hasError: boolean;
}

export type InspectRequestResult =
  | { ok: true; request: RequestInspection }
  | { ok: false; error: { code: 'REQUEST_NOT_FOUND'; message: string } };

export class KeraService {
  readonly #redactionPolicy: RedactionPolicy;

  constructor(
    private readonly repository: Pick<
      RequestRepository,
      'listSummaries' | 'getById' | 'deleteAll' | 'deleteOlderThan'
    >,
    config: Pick<KeraConfig, 'redactionPolicy'> = {},
  ) {
    this.#redactionPolicy = redactionPolicySchema.parse(config.redactionPolicy);
  }

  listRequests(filters: ListRequestOptions = {}): RequestListItem[] {
    if (filters.limit !== undefined && filters.limit > MAX_LIST_LIMIT) {
      throw new Error(`listRequests limit must be at most ${String(MAX_LIST_LIMIT)}.`);
    }
    return this.repository.listSummaries(filters).map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      method: row.method,
      path: row.path,
      provider: row.provider,
      eventType: row.eventType,
      responseStatus: row.responseStatus,
      durationMs: row.durationMs,
      replayedFromId: row.replayedFromId,
      hasError: row.errorMessage !== null,
    }));
  }

  inspectRequest(id: string, options: { raw?: boolean } = {}): InspectRequestResult {
    const { raw } = inspectOptions.parse(options);
    const record = this.repository.getById(requestIdSchema.parse(id));
    if (record === undefined) {
      return {
        ok: false,
        error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
      };
    }
    return { ok: true, request: compressRequest(record, raw, this.#redactionPolicy) };
  }

  clearTraffic(options: { olderThanMinutes?: number } = {}): { deletedCount: number } {
    const { olderThanMinutes } = clearOptions.parse(options);
    const deletedCount =
      olderThanMinutes === undefined
        ? this.repository.deleteAll()
        : this.repository.deleteOlderThan(olderThanMinutes);
    return { deletedCount };
  }
}
