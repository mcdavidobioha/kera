import { request as httpRequest, validateHeaderValue } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { z } from 'zod';
import type { KeraConfig } from '../config/config.js';
import { Capture, captureHeaders } from '../capture/capture-service.js';
import type { CapturedResponse, HeaderMap } from '../capture/types.js';
import {
  bodySchema,
  headerMapSchema,
  requestIdSchema,
  type RequestRecord,
} from '../db/request-record.js';
import type { RequestRepository } from '../db/request-repository.js';
import { detectWebhook } from '../providers/registry.js';
import { forwardHeaders, HOP_HEADER, unsupportedTransferCoding } from '../proxy/http-headers.js';
import {
  isSafeReplayRedirect,
  resolveReplayDestination,
  type ReplayDestination,
  type ReplayTargetConfig,
} from './destination-guard.js';

const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_REPLAY_BYTES = 8 * 1024 * 1024;
const REPLAY_HEADER = 'x-kera-replay-of';
const generatedHeaders = ['host', 'content-length', 'expect', REPLAY_HEADER];
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export interface ReplayOptions {
  overrideBody?: Uint8Array | string | null;
  overrideHeaders?: HeaderMap;
}

const replayOptions = z
  .object({
    overrideBody: z.union([z.string(), bodySchema]).optional(),
    overrideHeaders: headerMapSchema.optional(),
  })
  .strict();

type ReplayErrorCode =
  | 'REPLAY_UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'REQUEST_NOT_FOUND'
  | 'INCOMPLETE_BODY'
  | 'REQUEST_TOO_LARGE'
  | 'DESTINATION_BLOCKED'
  | 'UNSAFE_REDIRECT'
  | 'REPLAY_TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'UPSTREAM_ERROR'
  | 'CAPTURE_FAILED';

type ReplayError = { code: ReplayErrorCode; message: string };
type ReplayWarning = { code: 'SIGNATURE_MAY_BE_INVALID'; message: string };
export type ReplayResult = (
  | { ok: true; id: string; responseStatus: number; durationMs: number }
  | { ok: false; error: ReplayError; id?: string; responseStatus?: number }
) & { warnings?: ReplayWarning[] };

const timeoutError: ReplayError = { code: 'REPLAY_TIMEOUT', message: 'The replay timed out.' };
const signatureWarning: ReplayWarning = {
  code: 'SIGNATURE_MAY_BE_INVALID',
  message:
    'Kera did not re-sign the modified webhook body. Upstream signature verification may fail.',
};

export class ReplayService {
  readonly #targetConfig: ReplayTargetConfig;
  readonly #maxBytes: number;

  constructor(
    private readonly repository: Pick<RequestRepository, 'getById' | 'insert'>,
    config: ReplayTargetConfig & Pick<KeraConfig, 'maxBodyBytes'>,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {
    if (!Number.isSafeInteger(config.maxBodyBytes) || config.maxBodyBytes < 1) {
      throw new Error('Replay requires a positive maxBodyBytes.');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) {
      throw new Error('Replay timeout must be an integer from 1 to 2147483647.');
    }
    this.#maxBytes = Math.min(config.maxBodyBytes, MAX_REPLAY_BYTES);
    this.#targetConfig = {
      targetUrl: config.targetUrl,
      listenHost: config.listenHost,
      listenPort: config.listenPort,
    };
  }

  async replayRequest(
    id: string,
    options: ReplayOptions = {},
    additionalListener?: Pick<KeraConfig, 'listenHost' | 'listenPort'>,
  ): Promise<ReplayResult> {
    const parsed = replayOptions.safeParse(options);
    if (!requestIdSchema.safeParse(id).success || !parsed.success) {
      return {
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Specify a capture ID and valid body or header overrides only.',
        },
      };
    }
    const original = this.repository.getById(id);
    if (!original) {
      return {
        ok: false,
        error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
      };
    }
    const path = requestTarget(original);
    if (path === null) {
      return {
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'The stored request has an unsupported method, target, or capture ID.',
        },
      };
    }

    const { overrideBody, overrideHeaders } = parsed.data;
    const incompleteBody =
      original.requestBodyTruncated ||
      (original.requestBody?.byteLength ?? 0) !== original.requestBodySize;
    if (overrideBody === undefined && incompleteBody) {
      return {
        ok: false,
        error: {
          code: 'INCOMPLETE_BODY',
          message: 'The original request body is incomplete. Supply a complete body override.',
        },
      };
    }
    const source = overrideBody === undefined ? original.requestBody : overrideBody;
    const size = typeof source === 'string' ? Buffer.byteLength(source) : (source?.byteLength ?? 0);
    if (size > this.#maxBytes) {
      return {
        ok: false,
        error: {
          code: 'REQUEST_TOO_LARGE',
          message: 'The replay request body exceeds the configured size limit.',
        },
      };
    }
    const body =
      source === null
        ? null
        : typeof source === 'string'
          ? Buffer.from(source, 'utf8')
          : Buffer.from(source);

    const controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);
    try {
      let destination: ReplayDestination;
      try {
        const timedOut = new Promise<never>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error(timeoutError.message));
            },
            { once: true },
          );
        });
        destination = await Promise.race([
          resolveReplayDestination(this.#targetConfig, additionalListener),
          timedOut,
        ]);
      } catch (error) {
        return {
          ok: false,
          error: signal.aborted
            ? timeoutError
            : {
                code: 'DESTINATION_BLOCKED',
                message:
                  error instanceof Error ? error.message : 'The replay destination was denied.',
              },
        };
      }

      const headers = replayHeaders(original, destination.target, body, overrideHeaders);
      const capture = new Capture(
        {
          method: original.method,
          path: original.path,
          rawQuery: original.rawQuery,
          requestHeaders: captureHeaders(headers),
        },
        this.#maxBytes,
      );
      if (body !== null) capture.requestBody.append(body);
      const { response, error } = await exchange(
        destination,
        original.method,
        path,
        headers,
        body,
        capture,
        this.#maxBytes,
        signal,
      );
      const bodyChanged =
        overrideBody !== undefined &&
        (incompleteBody ||
          size !== original.requestBodySize ||
          (body !== null && original.requestBody !== null && !body.equals(original.requestBody)));
      const warnings =
        bodyChanged && detectWebhook(original.requestHeaders).signed
          ? { warnings: [{ ...signatureWarning }] }
          : {};
      const saved = capture.persist(this.repository, response, error?.message ?? null, {
        replayedFromId: original.id,
      });
      const status = response === null ? {} : { responseStatus: response.status };
      if (saved === null) {
        return {
          ok: false,
          error: {
            code: 'CAPTURE_FAILED',
            message:
              'The replay ran but could not be saved. Check the SQLite database before trying again.',
          },
          ...status,
          ...warnings,
        };
      }
      if (error !== null)
        return { ok: false, error: { ...error }, id: saved.id, ...status, ...warnings };
      if (response === null) throw new Error('A completed replay must have a response.');
      return { ok: true, ...saved, responseStatus: response.status, ...warnings };
    } finally {
      clearTimeout(timer);
    }
  }
}

function requestTarget({ method, path, rawQuery, id }: RequestRecord): string | null {
  if (
    !path.startsWith('/') ||
    /[?#\\]/.test(path) ||
    rawQuery.includes('#') ||
    method.toUpperCase() !== method ||
    method === 'CONNECT'
  )
    return null;
  const target = rawQuery ? `${path}?${rawQuery}` : path;
  if (/[^\x21-\x7e]/.test(target)) return null;
  try {
    validateHeaderValue(REPLAY_HEADER, id);
    return target;
  } catch {
    return null;
  }
}

function replayHeaders(
  original: RequestRecord,
  target: URL,
  body: Buffer | null,
  overrides: HeaderMap | undefined,
): string[] {
  const headers = captureHeaders(forwardHeaders(original.requestHeaders, generatedHeaders));
  const result = forwardHeaders({ ...headers, ...overrides }, generatedHeaders);
  result.push(
    'host',
    target.host,
    'connection',
    'close',
    HOP_HEADER,
    '1',
    REPLAY_HEADER,
    original.id,
  );
  if (body !== null) result.push('content-length', String(body.byteLength));
  return result;
}

function exchange(
  destination: ReplayDestination,
  method: string,
  path: string,
  headers: string[],
  body: Buffer | null,
  capture: Capture,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ response: CapturedResponse | null; error: ReplayError | null }> {
  const secure = destination.target.protocol === 'https:';
  const send = secure ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    let response: CapturedResponse | null = null;
    let settled = false;
    const finish = (error: ReplayError | null) => {
      if (settled) return;
      settled = true;
      resolve({ response, error });
    };
    const interrupted = () => {
      finish(
        signal.aborted
          ? timeoutError
          : { code: 'UPSTREAM_ERROR', message: 'The upstream replay exchange was interrupted.' },
      );
    };

    try {
      const options: RequestOptions = {
        method,
        path,
        headers,
        agent: false,
        family: destination.family,
        lookup: destination.lookup,
        signal,
        rejectUnauthorized: true,
      };
      const request = send(destination.target, options, (incoming) => {
        incoming.on('error', interrupted);
        const headers = captureHeaders(incoming.rawHeaders);
        const status = incoming.statusCode;
        if (status !== undefined) response = { status, headers };
        if (status === undefined || unsupportedTransferCoding(headers)) {
          finish({
            code: 'UPSTREAM_ERROR',
            message:
              'The upstream replay response was invalid or used an unsupported transfer coding.',
          });
          incoming.destroy();
          return;
        }
        const location = headers.location;
        if (
          redirectStatuses.has(status) &&
          location !== undefined &&
          (typeof location !== 'string' || !isSafeReplayRedirect(destination.target, location))
        ) {
          finish({
            code: 'UNSAFE_REDIRECT',
            message: 'The upstream redirect did not point to the configured replay origin.',
          });
          incoming.destroy();
          return;
        }
        let received = 0;
        incoming.on('data', (chunk: Buffer) => {
          capture.responseBody.append(chunk);
          received += chunk.length;
          if (received > maxBytes) {
            finish({
              code: 'RESPONSE_TOO_LARGE',
              message: 'The upstream replay response exceeded the configured size limit.',
            });
            incoming.destroy();
          }
        });
        incoming.once('end', () => {
          finish(null);
          // A complete early response can leave an upload waiting on a peer that stopped reading.
          if (!request.writableFinished) request.destroy();
        });
      });
      // Keep Node's header byte limit while preserving all fields, including repeated Location.
      request.maxHeadersCount = 0;
      request.on('error', interrupted);
      request.on('upgrade', (_incoming, socket) => {
        finish({
          code: 'UPSTREAM_ERROR',
          message: 'Replay does not support upgrading the upstream connection.',
        });
        socket.destroy();
      });
      request.on('socket', (socket) => {
        socket.once(secure ? 'secureConnect' : 'connect', () => {
          if (settled) return;
          if (!destination.matches(socket)) {
            finish({
              code: 'DESTINATION_BLOCKED',
              message: 'The connected address did not match the validated replay target.',
            });
            request.destroy();
            return;
          }
          // Do not send any request bytes before checking the connected peer.
          request.end(body ?? undefined);
        });
      });
    } catch {
      finish({ code: 'UPSTREAM_ERROR', message: 'Could not start the upstream replay request.' });
    }
  });
}
