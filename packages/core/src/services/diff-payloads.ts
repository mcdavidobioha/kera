import { isDeepStrictEqual } from 'node:util';
import type { RequestRecord } from '../db/request-record.js';
import { isSensitiveJsonKey, redactJsonValue, type JsonValue } from '../redaction/redact.js';

const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_DIFF_BYTES = 48 * 1024;
const MAX_DIFF_ENTRIES = 200;

type Added = { path: string; value: JsonValue };
type Removed = Added;
type Changed = { path: string; before: JsonValue; after: JsonValue };

export type PayloadDiffResult =
  | { ok: true; added: Added[]; removed: Removed[]; changed: Changed[]; truncated: boolean }
  | {
      ok: false;
      error: {
        code: 'REQUEST_NOT_FOUND' | 'NON_JSON_PAYLOAD' | 'PAYLOAD_LIMIT';
        side: 'a' | 'b';
        message: string;
      };
    };

type PayloadError = Extract<PayloadDiffResult, { ok: false }>['error'];
type ParsedPayload = { ok: true; value: JsonValue } | { ok: false; error: PayloadError };

function parsePayload(record: RequestRecord | undefined, side: 'a' | 'b'): ParsedPayload {
  if (!record) {
    return {
      ok: false,
      error: {
        code: 'REQUEST_NOT_FOUND',
        side,
        message: 'No captured request found for that side.',
      },
    };
  }
  const { requestBody, requestBodySize, requestBodyTruncated } = record;
  if (requestBodyTruncated || (requestBody?.byteLength ?? 0) < requestBodySize) {
    return {
      ok: false,
      error: {
        code: 'NON_JSON_PAYLOAD',
        side,
        message: 'The captured request body is incomplete.',
      },
    };
  }
  if (!requestBody?.byteLength) {
    return {
      ok: false,
      error: { code: 'NON_JSON_PAYLOAD', side, message: 'The captured request body is empty.' },
    };
  }
  const encodings = [record.requestHeaders['content-encoding'] ?? []].flat();
  if (encodings.some((value) => value.trim().toLowerCase() !== 'identity')) {
    return {
      ok: false,
      error: {
        code: 'NON_JSON_PAYLOAD',
        side,
        message: 'The captured request body has a content encoding; the diff requires UTF-8 JSON.',
      },
    };
  }
  if (requestBody.byteLength > MAX_INPUT_BYTES) {
    return {
      ok: false,
      error: {
        code: 'PAYLOAD_LIMIT',
        side,
        message: 'The captured request body exceeds the JSON diff size limit.',
      },
    };
  }

  let value: JsonValue;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(requestBody);
    // JSON.parse without a reviver only produces JSON values.
    value = JSON.parse(text) as JsonValue;
  } catch {
    return {
      ok: false,
      error: {
        code: 'NON_JSON_PAYLOAD',
        side,
        message: 'The captured request body is not valid UTF-8 JSON.',
      },
    };
  }

  if (exceedsDepth(value)) {
    return {
      ok: false,
      error: {
        code: 'PAYLOAD_LIMIT',
        side,
        message: 'The captured JSON exceeds the diff nesting limit.',
      },
    };
  }
  return { ok: true, value };
}

function exceedsDepth(value: JsonValue, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth >= MAX_DEPTH) return true;
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.some((child) => exceedsDepth(child, depth + 1));
}

function childPath(parent: string, key: string): string {
  return `${parent}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

export function diffPayloads(
  left: RequestRecord | undefined,
  right: RequestRecord | undefined,
): PayloadDiffResult {
  const a = parsePayload(left, 'a');
  if (!a.ok) return a;
  const b = parsePayload(right, 'b');
  if (!b.ok) return b;

  const result: Extract<PayloadDiffResult, { ok: true }> = {
    ok: true,
    added: [],
    removed: [],
    changed: [],
    truncated: false,
  };
  let remainingBytes = MAX_DIFF_BYTES;
  let remainingEntries = MAX_DIFF_ENTRIES;

  function emit<T extends Added | Changed>(entries: T[], entry: T): void {
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (remainingEntries === 0 || bytes > remainingBytes) {
      result.truncated = true;
      return;
    }
    entries.push(entry);
    remainingEntries--;
    remainingBytes -= bytes;
  }

  function visit(
    before: JsonValue | undefined,
    after: JsonValue | undefined,
    path: string,
    key = '',
  ): void {
    if (before === undefined) {
      if (after !== undefined) emit(result.added, { path, value: redactJsonValue(after, key) });
      return;
    }
    if (after === undefined) {
      emit(result.removed, { path, value: redactJsonValue(before, key) });
      return;
    }
    if (before === after) return;

    if (!isSensitiveJsonKey(key)) {
      const beforeArray = Array.isArray(before);
      const afterArray = Array.isArray(after);
      if (beforeArray && afterArray) {
        for (let index = 0; index < Math.max(before.length, after.length); index++) {
          visit(before[index], after[index], `${path}/${String(index)}`);
        }
        return;
      }
      if (
        !beforeArray &&
        !afterArray &&
        before !== null &&
        after !== null &&
        typeof before === 'object' &&
        typeof after === 'object'
      ) {
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
        for (const name of keys) {
          visit(
            Object.hasOwn(before, name) ? before[name] : undefined,
            Object.hasOwn(after, name) ? after[name] : undefined,
            childPath(path, name),
            name,
          );
        }
        return;
      }
    }
    if (!isDeepStrictEqual(before, after)) {
      emit(result.changed, {
        path,
        before: redactJsonValue(before, key),
        after: redactJsonValue(after, key),
      });
    }
  }
  visit(a.value, b.value, '');
  return result;
}
