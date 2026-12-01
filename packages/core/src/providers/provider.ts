import type { HeaderMap } from '../capture/types.js';

export interface WebhookProvider {
  readonly name: string;
  readonly signatureHeaders?: readonly string[];
  detect(headers: HeaderMap, body?: Uint8Array): { matched: boolean; eventType?: string };
}

export function signedProvider(
  name: string,
  signatureHeader: string,
  eventField?: string,
): WebhookProvider {
  return {
    name,
    signatureHeaders: [signatureHeader],
    detect(headers, body) {
      if (!Object.hasOwn(headers, signatureHeader)) return { matched: false };
      const eventType = eventField === undefined ? undefined : readEventField(body, eventField);
      return eventType === undefined ? { matched: true } : { matched: true, eventType };
    },
  };
}

export function isEventLabel(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(value);
}

export function singleHeader(headers: HeaderMap, name: string): string | undefined {
  const value = headers[name];
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined;
  return value;
}

export function readEventField(body: Uint8Array | undefined, field: string): string | undefined {
  if (body === undefined) return undefined;

  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, field)) {
      return undefined;
    }
    const label = (value as Record<string, unknown>)[field];
    return isEventLabel(label) ? label : undefined;
  } catch {
    // Invalid UTF-8 or JSON doesn't prevent detection from headers.
    return undefined;
  }
}
