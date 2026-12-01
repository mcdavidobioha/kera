import { randomUUID } from 'node:crypto';
import type { RequestRepository } from '../db/request-repository.js';
import { detectWebhook } from '../providers/registry.js';
import { EARLY_UPSTREAM_RESPONSE, INTERRUPTED_UPLOAD } from './request-body.js';
import type { CapturedRequest, CapturedResponse, HeaderMap } from './types.js';

export function captureHeaders(rawHeaders: readonly string[]): HeaderMap {
  const headers = new Map<string, string | string[]>();
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]?.toLowerCase();
    const value = rawHeaders[index + 1];
    if (name === undefined || value === undefined) continue;
    const previous = headers.get(name);
    if (Array.isArray(previous)) previous.push(value);
    else headers.set(name, previous === undefined ? value : [previous, value]);
  }
  return Object.fromEntries(headers);
}

class BodyCapture {
  #buffer = Buffer.alloc(0);
  #storedBytes = 0;
  #totalBytes = 0;

  constructor(private readonly limit: number) {}

  readonly append = (chunk: Buffer): void => {
    this.#totalBytes += chunk.byteLength;
    const keep = Math.min(chunk.byteLength, this.limit - this.#storedBytes);
    if (keep === 0) return;

    const end = this.#storedBytes + keep;
    if (end > this.#buffer.byteLength) {
      const capacity = Math.min(this.limit, Math.max(end, this.#buffer.byteLength * 2));
      const next = Buffer.allocUnsafe(capacity);
      this.#buffer.copy(next, 0, 0, this.#storedBytes);
      this.#buffer = next;
    }
    chunk.copy(this.#buffer, this.#storedBytes, 0, keep);
    this.#storedBytes = end;
  };

  snapshot() {
    return {
      body: this.#storedBytes === 0 ? null : this.#buffer.subarray(0, this.#storedBytes),
      size: this.#totalBytes,
      truncated: this.#storedBytes < this.#totalBytes,
    };
  }
}

export class Capture {
  readonly #id = randomUUID();
  readonly #timestamp = Date.now();
  readonly #startedAt = performance.now();
  readonly requestBody: BodyCapture;
  readonly responseBody: BodyCapture;

  constructor(
    private readonly request: CapturedRequest,
    maxBodyBytes: number,
  ) {
    this.requestBody = new BodyCapture(maxBodyBytes);
    this.responseBody = new BodyCapture(maxBodyBytes);
  }

  persist(
    repository: Pick<RequestRepository, 'insert'>,
    response: CapturedResponse | null,
    errorMessage: string | null,
    {
      replayedFromId = null,
      requestComplete = true,
    }: {
      replayedFromId?: string | null;
      requestComplete?: boolean;
    } = {},
  ): { id: string; durationMs: number } | null {
    const requestBody = this.requestBody.snapshot();
    const responseBody = this.responseBody.snapshot();
    const durationMs = Math.round(performance.now() - this.#startedAt);
    try {
      const { provider, eventType } = detectWebhook(
        this.request.requestHeaders,
        requestComplete && !requestBody.truncated ? (requestBody.body ?? undefined) : undefined,
      );
      repository.insert({
        ...this.request,
        id: this.#id,
        timestamp: this.#timestamp,
        durationMs,
        requestBody: requestBody.body,
        requestBodySize: requestBody.size,
        requestBodyTruncated: requestBody.truncated,
        responseStatus: response?.status ?? null,
        responseHeaders: response?.headers ?? null,
        responseBody: responseBody.body,
        responseBodySize: responseBody.size,
        responseBodyTruncated: responseBody.truncated,
        errorMessage:
          requestComplete || errorMessage === EARLY_UPSTREAM_RESPONSE
            ? errorMessage
            : [errorMessage, INTERRUPTED_UPLOAD].filter(Boolean).join(' '),
        provider,
        eventType,
        replayedFromId,
      });
      return { id: this.#id, durationMs };
    } catch {
      console.error(`Kera could not save capture ${this.#id}. Check the SQLite database.`);
      return null;
    }
  }
}
