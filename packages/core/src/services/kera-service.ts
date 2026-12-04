import { z } from 'zod';
import { redactionPolicySchema, type KeraConfig, type RedactionPolicy } from '../config/config.js';
import { compressRequest, type RequestInspection } from '../compression/compress-request.js';
import { requestIdSchema } from '../db/request-record.js';
import {
  ageInMinutesSchema,
  type ListRequestOptions,
  type RequestRepository,
} from '../db/request-repository.js';
import { redactUrl } from '../redaction/redact.js';
import { ReplayService, type ReplayOptions, type ReplayResult } from '../replay/replay-service.js';
import type { TunnelProvider } from '../tunnel/tunnel-provider.js';
import { diffPayloads, type PayloadDiffResult } from './diff-payloads.js';
import { requestCurl } from './request-curl.js';

const MAX_LIST_LIMIT = 1000;
const inspectOptions = z.object({ raw: z.boolean().default(false) }).strict();
const clearOptions = z.object({ olderThanMinutes: ageInMinutesSchema.optional() }).strict();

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
  flagged: boolean;
}

type OperationFailed = { ok: false; error: { code: 'OPERATION_FAILED'; message: string } };

export type InspectRequestResult =
  | { ok: true; request: RequestInspection & { flagged: boolean } }
  | { ok: false; error: { code: 'REQUEST_NOT_FOUND'; message: string } }
  | OperationFailed;

export type SetRequestFlagResult =
  | { ok: true; flagged: boolean }
  | { ok: false; error: { code: 'REQUEST_NOT_FOUND'; message: string } }
  | OperationFailed;

export type DeleteRequestResult =
  | { ok: true }
  | { ok: false; error: { code: 'REQUEST_NOT_FOUND'; message: string } }
  | OperationFailed;

export type ClearTrafficResult = { deletedCount: number } | OperationFailed;

type KeraTunnelStatus =
  | { state: 'disabled' | 'starting' }
  | { state: 'active'; url: string; provider: 'cloudflared'; targetUrl: string }
  | { state: 'failed'; message: string };

export class KeraService {
  readonly #redactionPolicy: RedactionPolicy;
  readonly #maxBodyBytes: number | undefined;
  readonly #replay?: ReplayService;
  readonly #targetUrl?: string;

  constructor(
    private readonly repository: Pick<
      RequestRepository,
      | 'listSummaries'
      | 'getById'
      | 'deleteAll'
      | 'deleteById'
      | 'deleteOlderThan'
      | 'count'
      | 'countFlagged'
      | 'setFlagged'
    > &
      Partial<Pick<RequestRepository, 'insert' | 'getTrafficVersion' | 'subscribeToCaptures'>>,
    config: Pick<KeraConfig, 'redactionPolicy'> &
      Partial<Pick<KeraConfig, 'targetUrl' | 'listenHost' | 'listenPort' | 'maxBodyBytes'>> = {},
    private readonly tunnel?: Pick<TunnelProvider, 'getStatus'>,
  ) {
    this.#redactionPolicy = redactionPolicySchema.parse(config.redactionPolicy);
    const { targetUrl, listenHost, listenPort, maxBodyBytes } = config;
    this.#maxBodyBytes = z.number().int().positive().optional().parse(maxBodyBytes);
    if (targetUrl !== undefined) this.#targetUrl = redactUrl(targetUrl);
    if (
      targetUrl !== undefined &&
      listenHost !== undefined &&
      listenPort !== undefined &&
      maxBodyBytes !== undefined &&
      repository.insert !== undefined
    ) {
      this.#replay = new ReplayService(
        {
          getById: repository.getById.bind(repository),
          insert: repository.insert.bind(repository),
        },
        { targetUrl, listenHost, listenPort, maxBodyBytes },
      );
    }
  }

  get replayEnabled(): boolean {
    return this.#replay !== undefined;
  }

  getTrafficVersion(): string | undefined {
    return this.repository.getTrafficVersion?.();
  }

  subscribeToCaptures(listener: () => void): (() => void) | undefined {
    return this.repository.subscribeToCaptures?.(listener);
  }

  getTunnelStatus(): KeraTunnelStatus {
    if (this.#targetUrl === undefined || this.tunnel === undefined) return { state: 'disabled' };
    const status = this.tunnel.getStatus();
    switch (status.state) {
      case 'active':
        return { ...status, provider: 'cloudflared', targetUrl: this.#targetUrl };
      case 'failed':
        return status;
      case 'idle':
        return { state: 'disabled' };
      case 'starting':
        return { state: 'starting' };
    }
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
      flagged: row.flagged,
    }));
  }

  countRequests(): number {
    return this.repository.count();
  }

  countFlaggedRequests(): number {
    return this.repository.countFlagged();
  }

  inspectRequest(id: string, options: { raw?: boolean } = {}): InspectRequestResult {
    const { raw } = inspectOptions.parse(options);
    return this.#inspectRequest(id, raw, this.#redactionPolicy);
  }

  getRequestCurl(id: string) {
    const result = this.#inspectRequest(id, true, 'redact');
    if (!result.ok) return result;
    const origin = this.#targetUrl ? new URL(this.#targetUrl).origin : 'http://127.0.0.1:4000';
    return { ok: true as const, ...requestCurl(result.request, origin) };
  }

  #inspectRequest(id: string, raw: boolean, policy: RedactionPolicy): InspectRequestResult {
    const requestId = requestIdSchema.parse(id);
    try {
      const record = this.repository.getById(requestId);
      if (record === undefined) {
        return {
          ok: false,
          error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
        };
      }
      return {
        ok: true,
        request: {
          ...compressRequest(record, raw, policy, this.#maxBodyBytes),
          flagged: record.flagged,
        },
      };
    } catch {
      console.error('Kera could not inspect the capture.');
      return {
        ok: false,
        error: {
          code: 'OPERATION_FAILED',
          message: 'Could not inspect the capture. Check the local SQLite database.',
        },
      };
    }
  }

  setRequestFlag(id: string, flagged: boolean): SetRequestFlagResult {
    const requestId = requestIdSchema.parse(id);
    const value = z.boolean().parse(flagged);
    try {
      if (!this.repository.setFlagged(requestId, value)) {
        return {
          ok: false,
          error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
        };
      }
      return { ok: true, flagged: value };
    } catch {
      console.error('Kera could not update the capture flag.');
      return {
        ok: false,
        error: {
          code: 'OPERATION_FAILED',
          message: 'Could not update the capture flag. Check the local SQLite database.',
        },
      };
    }
  }

  replayRequest(
    id: string,
    options: ReplayOptions = {},
    additionalListener?: Pick<KeraConfig, 'listenHost' | 'listenPort'>,
  ): Promise<ReplayResult> {
    if (!this.#replay) {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'REPLAY_UNAVAILABLE',
          message: 'Replay requires a validated local config and a writable request repository.',
        },
      });
    }
    return this.#replay.replayRequest(id, options, additionalListener);
  }

  diffPayloads(idA: string, idB: string): PayloadDiffResult {
    const a = requestIdSchema.parse(idA);
    const b = requestIdSchema.parse(idB);
    return diffPayloads(this.repository.getById(a), this.repository.getById(b));
  }

  deleteRequest(id: string): DeleteRequestResult {
    const requestId = requestIdSchema.parse(id);
    try {
      if (!this.repository.deleteById(requestId)) {
        return {
          ok: false,
          error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
        };
      }
      return { ok: true };
    } catch {
      console.error('Kera could not delete the capture.');
      return {
        ok: false,
        error: {
          code: 'OPERATION_FAILED',
          message: 'Could not delete the capture. Check the local SQLite database.',
        },
      };
    }
  }

  clearTraffic(options: { olderThanMinutes?: number } = {}): ClearTrafficResult {
    const { olderThanMinutes } = clearOptions.parse(options);
    try {
      const deletedCount =
        olderThanMinutes === undefined
          ? this.repository.deleteAll()
          : this.repository.deleteOlderThan(olderThanMinutes);
      return { deletedCount };
    } catch {
      console.error('Kera could not clear captured traffic.');
      return {
        ok: false,
        error: {
          code: 'OPERATION_FAILED',
          message: 'Could not clear captured traffic. Check the local SQLite database.',
        },
      };
    }
  }
}
