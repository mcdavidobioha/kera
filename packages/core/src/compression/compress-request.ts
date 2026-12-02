import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import type { RedactionPolicy } from '../config/config.js';
import { isIncompleteRequestBody } from '../capture/request-body.js';
import type { HeaderMap } from '../capture/types.js';
import type { RequestRecord, RequestSummary } from '../db/request-record.js';
import {
  parseRedactedJson,
  redactDiagnostic,
  redactHeaders,
  redactQuery,
  type JsonValue,
} from '../redaction/redact.js';
import { failureHint, type FailureHint } from './failure-hint.js';
import { summarizeHtml } from './summarize-html.js';

const KiB = 1024;
const MAX_BODY_INPUT_BYTES = 1024 * KiB;
const MAX_JSON_STRING_CHARS = 512;
const MAX_JSON_ARRAY_ITEMS = 20;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_NODES = 256;

const decompressors = new Map([
  ['gzip', gunzipSync],
  ['x-gzip', gunzipSync],
  ['deflate', inflateSync],
  ['br', brotliDecompressSync],
]);

// Allow room for both bodies, both header maps, eight strings and the fixed metadata.
const previewLimits = { body: 4 * KiB, headers: 2 * KiB, query: 2 * KiB, field: 512 };
const rawLimits = { body: 16 * KiB, headers: 8 * KiB, query: 4 * KiB, field: KiB };

const noisyHeaders = new Set([
  'accept-encoding',
  'accept-language',
  'upgrade-insecure-requests',
  'cache-control',
  'pragma',
  'etag',
  'if-none-match',
  'if-modified-since',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);
const usefulHeader =
  /^(?:content-type|user-agent|x-request-id|x-forwarded-for|x-kera-hop)$|stripe|github|x-hub-|webhook|signature/;

export type BodyPreview =
  | { format: 'json'; value: JsonValue }
  | { format: 'text' | 'base64' | 'json-preview'; value: string }
  | { format: 'html-summary'; title: string | null; text: string }
  | { format: 'omitted'; reason: string };

export interface InspectionTruncation {
  field: string;
  truncated: true;
  originalBytes: number;
  originalChars?: number;
  originalItems?: number;
  capturedBytes?: number;
  hint: string;
}

export interface RequestInspection extends RequestSummary {
  mode: 'compressed' | 'raw';
  redacted: boolean;
  requestHeaders: HeaderMap;
  requestBody: BodyPreview | null;
  responseHeaders: HeaderMap | null;
  responseBody: BodyPreview | null;
  truncations: InspectionTruncation[];
  failureHint: FailureHint | null;
}

type AddTruncation = (details: Omit<InspectionTruncation, 'truncated' | 'hint'>) => void;

interface BodySource {
  bytes: Uint8Array | null;
  size: number;
  captureTruncated: boolean;
  headers: HeaderMap | null;
}

export function searchableRequestBody(source: BodySource): string {
  // Search can scan many captures at once, so it does not decompress bodies.
  const body = presentBody(
    'requestBody',
    source,
    { raw: true, redact: true, budget: rawLimits.body },
    () => {},
  );
  return body?.format === 'text' ? body.value : '';
}

export function compressRequest(
  record: RequestRecord,
  raw: boolean,
  policy: RedactionPolicy,
  maxBodyBytes = MAX_BODY_INPUT_BYTES,
): RequestInspection {
  const redact = !raw || policy !== 'allow-unredacted-raw';
  const limits = raw ? rawLimits : previewLimits;
  const bodyOptions = {
    raw,
    redact,
    budget: limits.body,
    maxOutputLength: Math.min(maxBodyBytes, MAX_BODY_INPUT_BYTES),
  };
  const truncations: InspectionTruncation[] = [];
  const addTruncation: AddTruncation = (details) => {
    const hint = raw
      ? 'Use the local capture store to access the retained bytes.'
      : 'Request a larger, bounded preview with inspectRequest(id, { raw: true }).';
    truncations.push({ ...details, truncated: true, hint });
  };
  const scalar = (field: string, value: string, budget = limits.field): string => {
    const fitted = fitText(value, budget);
    if (fitted !== value) {
      addTruncation({
        field,
        originalBytes: Buffer.byteLength(value),
        originalChars: value.length,
      });
    }
    return fitted;
  };
  const nullableScalar = (field: string, value: string | null) =>
    value === null ? null : scalar(field, value);
  const headers = (field: string, original: HeaderMap) =>
    boundHeaders(redactHeaders(original, redact), raw, limits.headers, field, addTruncation);

  const { requestBody, responseBody, requestHeaders, responseHeaders, ...summary } = record;
  const requestSource: BodySource = {
    bytes: requestBody,
    size: record.requestBodySize,
    captureTruncated: isIncompleteRequestBody(record),
    headers: requestHeaders,
  };
  const responseSource: BodySource = {
    bytes: responseBody,
    size: record.responseBodySize,
    captureTruncated: record.responseBodyTruncated,
    headers: responseHeaders,
  };
  return {
    ...summary,
    mode: raw ? 'raw' : 'compressed',
    redacted: redact,
    id: scalar('id', record.id),
    method: scalar('method', record.method),
    path: scalar('path', record.path),
    rawQuery: scalar(
      'rawQuery',
      redact ? redactQuery(record.rawQuery) : record.rawQuery,
      limits.query,
    ),
    provider: nullableScalar('provider', record.provider),
    eventType: nullableScalar('eventType', record.eventType),
    errorMessage: nullableScalar('errorMessage', record.errorMessage),
    replayedFromId: nullableScalar('replayedFromId', record.replayedFromId),
    requestHeaders: headers('requestHeaders', requestHeaders),
    responseHeaders: responseHeaders && headers('responseHeaders', responseHeaders),
    requestBody: presentBody('requestBody', requestSource, bodyOptions, addTruncation),
    responseBody: presentBody('responseBody', responseSource, bodyOptions, addTruncation),
    truncations,
    failureHint: failureHint({
      responseStatus: record.responseStatus,
      errorMessage: record.errorMessage,
      ...responseHintText(responseSource, bodyOptions.maxOutputLength),
      requestJson: completeJson(decodedBody(requestSource, bodyOptions.maxOutputLength)),
    }),
  };
}

// The hint always reads redacted data, whatever the raw mode and redaction policy say.
function completeJson(decoded: DecodedBody | null): unknown {
  if (!decoded?.complete || decoded.text === null) return undefined;
  try {
    return parseRedactedJson(decoded.text);
  } catch {
    return undefined;
  }
}

function responseHintText(
  source: BodySource,
  maxOutputLength: number,
): { responseText: string | null; responseJson: unknown } {
  const decoded = decodedBody(source, maxOutputLength);
  if (decoded?.text === undefined || decoded.text === null) {
    return { responseText: null, responseJson: undefined };
  }
  if (decoded.types.includes('text/html')) {
    const summary = summarizeHtml(decoded.text);
    return {
      responseText: redactDiagnostic(summary.title ?? summary.text),
      responseJson: undefined,
    };
  }
  return {
    responseText: redactDiagnostic(decoded.text),
    responseJson: completeJson(decoded),
  };
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

// Count UTF-8 bytes after JSON escaping, and never split a UTF-16 surrogate pair.
function fitText(value: string, byteLimit: number, charLimit = byteLimit): string {
  if (value.length <= charLimit && jsonBytes(value) <= byteLimit) return value;
  let low = 0;
  let high = Math.min(value.length, charLimit, byteLimit);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(value.slice(0, characterBoundary(value, middle))) <= byteLimit) low = middle;
    else high = middle - 1;
  }
  return value.slice(0, characterBoundary(value, low));
}

function characterBoundary(value: string, end: number): number {
  const before = value.charCodeAt(end - 1);
  const after = value.charCodeAt(end);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? end - 1 : end;
}

function boundHeaders(
  headers: HeaderMap,
  raw: boolean,
  budget: number,
  field: string,
  addTruncation: AddTruncation,
): HeaderMap {
  let entries = Object.entries(headers);
  if (!raw) {
    entries = entries.filter(
      ([name]) => !noisyHeaders.has(name) && !/^sec-(?:ch-ua|fetch-)/.test(name),
    );
    entries.sort(
      ([left], [right]) => Number(usefulHeader.test(right)) - Number(usefulHeader.test(left)),
    );
  }

  let originalBytes = 2;
  let usedBytes = 2;
  const kept: typeof entries = [];
  for (const [name, value] of entries) {
    const bytes = jsonBytes(name) + 1 + jsonBytes(value) + 1;
    originalBytes += bytes;
    if (usedBytes + bytes > budget) continue;
    usedBytes += bytes;
    kept.push([name, value]);
  }
  if (kept.length < entries.length) {
    addTruncation({ field, originalBytes: originalBytes - 1, originalItems: entries.length });
  }
  return Object.fromEntries(kept);
}

function mediaTypes(headers: HeaderMap | null): string[] {
  return [headers?.['content-type'] ?? []]
    .flat()
    .map((type) => (type.split(';', 1)[0] ?? '').trim().toLowerCase());
}

function decodeText(bytes: Uint8Array, complete: boolean): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
      stream: !complete,
    });
  } catch {
    return null;
  }
}

function isIncompleteBody({ bytes, size, captureTruncated }: BodySource): boolean {
  const capturedBytes = bytes?.byteLength ?? 0;
  return captureTruncated || capturedBytes < size || capturedBytes > MAX_BODY_INPUT_BYTES;
}

interface DecodedBody {
  text: string | null;
  complete: boolean;
  types: string[];
  omitted: string | null;
}

// Decompression and UTF-8 decoding live here so previews and the failure hint share them.
function decodedBody(source: BodySource, maxOutputLength?: number): DecodedBody | null {
  const { bytes, headers } = source;
  if (bytes === null || bytes.byteLength === 0) return null;
  const incomplete = isIncompleteBody(source);
  const types = mediaTypes(headers);
  const encodings = [headers?.['content-encoding'] ?? []]
    .flat()
    .flatMap((value) => value.split(','))
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value !== 'identity');
  const [encoding] = encodings;
  let textBytes: Uint8Array | null =
    encoding === undefined ? bytes.subarray(0, MAX_BODY_INPUT_BYTES) : null;
  const omitted = (reason: string): DecodedBody => ({
    text: null,
    complete: !incomplete,
    types,
    omitted: reason,
  });
  if (maxOutputLength !== undefined && encoding !== undefined && encodings.length === 1) {
    const decompress = decompressors.get(encoding);
    if (decompress) {
      if (incomplete) {
        return omitted('Compressed body is incomplete or exceeds the inspection input limit.');
      }
      try {
        textBytes = decompress(bytes, { maxOutputLength });
      } catch {
        return omitted(
          `Compressed (${encoding}) body could not be safely decompressed within inspection limit.`,
        );
      }
    }
  }
  return {
    text: textBytes === null ? null : decodeText(textBytes, !incomplete),
    complete: !incomplete,
    types,
    omitted: null,
  };
}

function presentBody(
  field: 'requestBody' | 'responseBody',
  source: BodySource,
  {
    raw,
    redact,
    budget,
    maxOutputLength,
  }: {
    raw: boolean;
    redact: boolean;
    budget: number;
    maxOutputLength?: number;
  },
  addTruncation: AddTruncation,
): BodyPreview | null {
  const { bytes, size } = source;
  const capturedBytes = bytes?.byteLength ?? 0;
  const incomplete = isIncompleteBody(source);
  let shortened = incomplete;
  let originalChars: number | undefined;
  let originalItems: number | undefined;
  const finish = (preview: BodyPreview): BodyPreview => {
    if (shortened) {
      addTruncation({
        field,
        originalBytes: size,
        capturedBytes,
        ...(originalChars === undefined ? {} : { originalChars }),
        ...(originalItems === undefined ? {} : { originalItems }),
      });
    }
    return preview;
  };
  const bounded = (value: string, limit: number): string => {
    const fitted = fitText(value, limit);
    if (fitted !== value) {
      originalChars = Math.max(originalChars ?? 0, value.length);
      shortened = true;
    }
    return fitted;
  };
  const decoded = decodedBody(source, maxOutputLength);
  if (bytes === null || decoded === null) {
    return incomplete
      ? finish({ format: 'omitted', reason: 'No body bytes were retained.' })
      : null;
  }
  if (decoded.omitted !== null) return finish({ format: 'omitted', reason: decoded.omitted });

  const { text, types } = decoded;
  const declaredJson = types.some((type) => type === 'application/json' || type.endsWith('+json'));
  const resemblesJson = text !== null && /^\s*[[{]/.test(text);

  if (redact && (declaredJson || resemblesJson)) {
    if (incomplete || text === null) {
      return finish({
        format: 'omitted',
        reason: 'Incomplete or non-UTF-8 JSON could not be safely redacted.',
      });
    }
    try {
      const value = parseRedactedJson(text);
      if (raw) {
        // Render only the parsed, redacted value; not all source members survive parsing.
        return finish({ format: 'text', value: bounded(JSON.stringify(value), budget) });
      }
      const compact = compactJson(value);
      shortened ||= compact.shortened;
      originalChars = compact.originalChars;
      originalItems = compact.originalItems;
      const serialized = JSON.stringify(compact.value);
      return jsonBytes(compact.value) <= budget
        ? finish({ format: 'json', value: compact.value })
        : finish({ format: 'json-preview', value: bounded(serialized, budget) });
    } catch {
      return finish({
        format: 'omitted',
        reason: 'Malformed or deeply nested JSON could not be safely redacted.',
      });
    }
  }

  const form = types.includes('application/x-www-form-urlencoded');
  const textual =
    types.length === 0 ||
    form ||
    declaredJson ||
    resemblesJson ||
    types.some(
      (type) => type.startsWith('text/') || type === 'application/xml' || type.endsWith('+xml'),
    );
  // eslint-disable-next-line no-control-regex -- Exclude binary controls while allowing tabs and newlines.
  if (!textual || text === null || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text)) {
    if (redact) {
      return finish({ format: 'omitted', reason: 'Binary, encoded, or non-UTF-8 body.' });
    }
    const prefix = bytes.subarray(0, 3 * Math.floor((budget - 2) / 4));
    shortened ||= prefix.byteLength < capturedBytes;
    return finish({ format: 'base64', value: Buffer.from(prefix).toString('base64') });
  }

  if (!raw && field === 'responseBody' && types.includes('text/html')) {
    const summary = summarizeHtml(text);
    return finish({
      format: 'html-summary',
      title: summary.title && bounded(summary.title, budget / 4),
      text: bounded(summary.text, (budget * 3) / 4),
    });
  }
  if (redact && form && incomplete) {
    return finish({
      format: 'omitted',
      reason: 'Incomplete form data could not be safely redacted.',
    });
  }
  return finish({
    format: 'text',
    value: bounded(redact && form ? redactQuery(text) : text, budget),
  });
}

function compactJson(value: unknown) {
  let remaining = MAX_JSON_NODES;
  let shortened = false;
  let originalChars: number | undefined;
  let originalItems: number | undefined;
  function visit(input: unknown, depth: number): JsonValue {
    remaining--;
    if (typeof input === 'string') {
      const prefix = fitText(input, MAX_JSON_STRING_CHARS * 6 + 2, MAX_JSON_STRING_CHARS);
      if (prefix !== input) {
        shortened = true;
        originalChars = Math.max(originalChars ?? 0, input.length);
      }
      return prefix;
    }
    if (typeof input === 'number') return Number.isFinite(input) ? input : null;
    if (typeof input === 'boolean') return input;
    if (input === null || typeof input !== 'object') return null;
    if (depth === MAX_JSON_DEPTH) {
      shortened = true;
      return Array.isArray(input) ? [] : {};
    }
    if (Array.isArray(input)) {
      const result: JsonValue[] = [];
      for (const item of input.slice(0, MAX_JSON_ARRAY_ITEMS) as unknown[]) {
        if (remaining <= 0) break;
        result.push(visit(item, depth + 1));
      }
      if (input.length > result.length) {
        shortened = true;
        originalItems = Math.max(originalItems ?? 0, input.length);
      }
      return result;
    }

    const entries: [string, JsonValue][] = [];
    for (const [name, child] of Object.entries(input)) {
      if (remaining <= 0) {
        shortened = true;
        break;
      }
      if (name.length > MAX_JSON_STRING_CHARS) {
        shortened = true;
        continue;
      }
      entries.push([name, visit(child, depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  const compact = visit(value, 0);
  return { value: compact, shortened, originalChars, originalItems };
}
