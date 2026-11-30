import type { HeaderMap } from '../capture/types.js';

const MASK = '[REDACTED]';
const sensitiveHeader = /token|secret|key|password|signature/i;
const credentialHeaders = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-shopify-hmac-sha256',
]);
const queryNames = new Set([
  'token',
  'accesstoken',
  'apikey',
  'secret',
  'password',
  'sig',
  'signature',
]);
const jsonNames = new Set([
  'password',
  'passwd',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'privatekey',
  'clientsecret',
  'authorization',
]);

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[-_]/g, '');
}

export function redactHeaders(headers: HeaderMap, enabled = true): HeaderMap {
  const result = new Map<string, string | string[]>();
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    const mask = enabled && (credentialHeaders.has(key) || sensitiveHeader.test(key));
    const values = Array.isArray(value)
      ? value.map((entry) => (mask ? MASK : entry))
      : mask
        ? MASK
        : value;
    const previous = result.get(key);
    result.set(key, previous === undefined ? values : [previous, values].flat());
  }
  return Object.fromEntries(result);
}

export function redactQuery(query: string): string {
  return query
    .split('&')
    .map((part) => {
      const separator = part.indexOf('=');
      if (separator < 0) return part;
      const rawName = part.slice(0, separator);
      const name = new URLSearchParams(`name=${rawName}`).get('name') ?? '';
      return queryNames.has(normalizedName(name)) ? `${rawName}=${encodeURIComponent(MASK)}` : part;
    })
    .join('&');
}

export function parseRedactedJson(text: string): { value: unknown; changed: boolean } {
  let changed = false;
  const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''), (key, entry: unknown): unknown => {
    if (!isSensitiveJsonKey(key)) return entry;
    changed = true;
    return MASK;
  });
  return { value, changed };
}

export function isSensitiveJsonKey(key: string): boolean {
  return jsonNames.has(normalizedName(key));
}

export function redactJsonValue(value: JsonValue, key = ''): JsonValue {
  if (isSensitiveJsonKey(key)) return MASK;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((child) => redactJsonValue(child));
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => [name, redactJsonValue(child, name)]),
  );
}
