import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { requestRecord } from '../../../tests/fixtures/request-record.js';
import { compressRequest } from '../src/compression/compress-request.js';
import { openDatabase } from '../src/db/database.js';
import { RequestRepository } from '../src/db/request-repository.js';
import { KeraService } from '../src/services/kera-service.js';

const payload = '{ "ok": true, "token": "secret_123" }';
const redacted = { ok: true, token: '[REDACTED]' };
const jsonPreview = { format: 'json', value: redacted };
const codecs = [
  { encoding: 'gzip', compress: gzipSync },
  { encoding: 'deflate', compress: deflateSync },
  { encoding: 'br', compress: brotliCompressSync },
] as const;

function encodedResponse(body: Buffer, encoding: string | string[]) {
  return requestRecord({
    responseHeaders: { 'content-type': 'application/json', 'content-encoding': encoding },
    responseBody: body,
    responseBodySize: body.length,
  });
}

it.each(codecs)('decompresses and redacts a $encoding JSON response', ({ encoding, compress }) => {
  const record = encodedResponse(compress(payload), encoding);
  expect(compressRequest(record, false, 'redact').responseBody).toEqual(jsonPreview);
  expect(compressRequest(record, true, 'redact').responseBody).toEqual({
    format: 'text',
    value: JSON.stringify(redacted),
  });
});

it('recognizes a normalized x-gzip coding on a request before redacting its JSON', () => {
  const body = gzipSync(payload);
  const record = requestRecord({
    requestHeaders: { 'content-encoding': ['identity', ' X-GZIP '] },
    requestBody: body,
    requestBodySize: body.length,
  });
  expect(compressRequest(record, false, 'redact').requestBody).toEqual(jsonPreview);
});

it.each(codecs)(
  'omits $encoding responses that expand past the configured limit',
  ({ encoding, compress }) => {
    const expanded = JSON.stringify({ padding: 'x'.repeat(4096), token: 'secret_123' });
    const body = compress(expanded);
    const record = encodedResponse(body, encoding);
    const limit = 256;
    expect(body.length).toBeLessThan(limit);
    expect(Buffer.byteLength(expanded)).toBeGreaterThan(limit);
    for (const raw of [false, true]) {
      expect(compressRequest(record, raw, 'allow-unredacted-raw', limit).responseBody).toEqual({
        format: 'omitted',
        reason: `Compressed (${encoding}) body could not be safely decompressed within inspection limit.`,
      });
    }
  },
);

it('omits corrupt gzip and does not render a complete gzip member from an incomplete capture', () => {
  const body = gzipSync(payload);
  const corrupt = encodedResponse(body.subarray(0, -1), 'gzip');
  expect(compressRequest(corrupt, false, 'redact').responseBody).toEqual({
    format: 'omitted',
    reason: 'Compressed (gzip) body could not be safely decompressed within inspection limit.',
  });

  const partial = {
    ...encodedResponse(body, 'gzip'),
    responseBodySize: body.length + 1,
    responseBodyTruncated: true,
  };
  const result = compressRequest(partial, false, 'redact');
  expect(result.responseBody).toMatchObject({ format: 'omitted' });
  expect(result.truncations).toMatchObject([
    { field: 'responseBody', capturedBytes: body.length, originalBytes: body.length + 1 },
  ]);
});

it('inspects a stored gzip response without changing the SQLite row', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'kera-encoded-inspection-'));
  const database = openDatabase(dataDir);
  try {
    const repository = new RequestRepository(database, 1000);
    const service = new KeraService(repository, { maxBodyBytes: 256 });
    const gzip = gzipSync(payload);
    const record = encodedResponse(gzip, 'gzip');
    repository.insert(record);
    const version = repository.getTrafficVersion();

    expect(service.inspectRequest(record.id)).toMatchObject({
      ok: true,
      request: {
        responseHeaders: { 'content-encoding': 'gzip' },
        responseBody: jsonPreview,
        responseBodySize: gzip.length,
        truncations: [],
      },
    });
    expect(repository.getById(record.id)?.responseBody).toEqual(gzip);
    expect(repository.getTrafficVersion()).toBe(version);
  } finally {
    database.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
