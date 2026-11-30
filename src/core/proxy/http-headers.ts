import type { HeaderMap } from '../capture/types.js';

export const HOP_HEADER = 'x-kera-hop';

const hopHeaders = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
  HOP_HEADER,
];

export function forwardHeaders(headers: HeaderMap, additionallyRemoved: string[] = []): string[] {
  const blocked = new Set([...hopHeaders, ...additionallyRemoved]);
  for (const line of [headers.connection ?? []].flat()) {
    for (const token of line.split(',')) blocked.add(token.trim().toLowerCase());
  }
  const forwarded: string[] = [];
  for (const [name, values] of Object.entries(headers)) {
    if (blocked.has(name)) continue;
    for (const value of [values].flat()) forwarded.push(name, value);
  }
  return forwarded;
}

export function unsupportedTransferCoding(headers: HeaderMap): boolean {
  const encoding = headers['transfer-encoding'];
  return encoding !== undefined && String(encoding).toLowerCase() !== 'chunked';
}
