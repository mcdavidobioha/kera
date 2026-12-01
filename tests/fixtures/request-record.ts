import type { RequestRecord } from '../../packages/mcp/src/index.js';

export function requestRecord(overrides: Partial<RequestRecord> = {}): RequestRecord {
  return {
    id: 'capture-1',
    timestamp: 1_700_000_000_000,
    method: 'POST',
    path: '/hooks',
    rawQuery: '',
    provider: null,
    eventType: null,
    requestHeaders: {},
    requestBody: null,
    requestBodySize: 0,
    requestBodyTruncated: false,
    responseStatus: 200,
    responseHeaders: {},
    responseBody: null,
    responseBodySize: 0,
    responseBodyTruncated: false,
    durationMs: 12,
    errorMessage: null,
    replayedFromId: null,
    ...overrides,
  };
}
