import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { compressRequest } from '../../packages/core/src/compression/compress-request.js';
import { requestRecord } from '../fixtures/request-record.js';

describe('inspection presentation', () => {
  it('removes low-signal headers and turns HTML error pages into plain title and text', () => {
    const html = Buffer.from(
      '<html><head><title>Server &amp; API error</title><style>hidden CSS</style></head>' +
        '<body><h1>500</h1><p>Try&nbsp;again <b>later</b>.</p><script>hidden script</script>' +
        '<div hidden>hidden text</div><template>hidden template</template>' +
        '<!-- hidden comment --><input value="hidden attribute"><p>Tom &copy; &#x1F680;</p></body></html>',
    );
    const record = requestRecord({
      requestHeaders: {
        'accept-encoding': 'gzip',
        'accept-language': 'en',
        'sec-ch-ua-platform': 'test',
        'sec-fetch-site': 'cross-site',
        'upgrade-insecure-requests': '1',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        etag: 'test',
        'if-none-match': 'test',
        'if-modified-since': 'test',
        connection: 'keep-alive',
        'keep-alive': 'timeout=5',
        'proxy-connection': 'keep-alive',
        te: 'trailers',
        trailer: 'x-timing',
        trailers: 'x-timing',
        upgrade: 'example',
        'content-type': 'application/json',
        'user-agent': 'test agent',
        'x-request-id': 'request-1',
        'x-forwarded-for': '127.0.0.1',
        'stripe-signature': 'fake-signature',
      },
      responseStatus: 500,
      responseHeaders: {
        'content-type': 'Text/HTML; charset=UTF-8',
        'transfer-encoding': 'chunked',
      },
      responseBody: html,
      responseBodySize: html.length,
    });
    const preview = compressRequest(record, false, 'redact');
    expect(preview.requestHeaders).toEqual({
      'content-type': 'application/json',
      'user-agent': 'test agent',
      'x-request-id': 'request-1',
      'x-forwarded-for': '127.0.0.1',
      'stripe-signature': '[REDACTED]',
    });
    expect(preview.responseBody).toEqual({
      format: 'html-summary',
      title: 'Server & API error',
      text: '500 Try again later. Tom © 🚀',
    });
    expect(preview.responseHeaders).toEqual({ 'content-type': 'Text/HTML; charset=UTF-8' });
    expect(preview.truncations).toEqual([]);
    const raw = compressRequest(record, true, 'redact');
    expect(raw.requestHeaders.connection).toBe('keep-alive');
    expect(raw.responseHeaders?.['transfer-encoding']).toBe('chunked');
  });

  it('bounds JSON strings and arrays and reports the sizes before truncation', () => {
    const description = '🦊'.repeat(900);
    const items = Array.from({ length: 75 }, (_, index) => ({ index, password: 'test-password' }));
    const bytes = Buffer.from(JSON.stringify({ description, items }));
    const record = requestRecord({
      requestHeaders: { 'content-type': 'application/vnd.test+json' },
      requestBody: bytes,
      requestBodySize: bytes.length,
    });
    const preview = compressRequest(record, false, 'redact');
    expect(preview.requestBody).toEqual({
      format: 'json',
      value: {
        description: description.slice(0, 512),
        items: items.slice(0, 20).map(({ index }) => ({ index, password: '[REDACTED]' })),
      },
    });
    expect(preview.truncations).toEqual([
      {
        field: 'requestBody',
        truncated: true,
        originalBytes: bytes.length,
        capturedBytes: bytes.length,
        originalChars: description.length,
        originalItems: items.length,
        hint: 'Request a larger, bounded preview with inspectRequest(id, { raw: true }).',
      },
    ]);
  });

  it('bounds oversized bodies, headers and metadata in the serialized result in both modes', () => {
    const text = '\u2028\\🦊\t'.repeat(50_000);
    const body = Buffer.from(text);
    const extraHeaders = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`x-note-${String(index)}`, 'a'.repeat(190)]),
    );
    const record = requestRecord({
      id: text,
      path: text,
      rawQuery: `visible=${text}&signature=test-signature`,
      provider: text,
      eventType: text,
      replayedFromId: text,
      errorMessage: text,
      requestBody: body,
      requestBodySize: body.length + 3,
      requestBodyTruncated: true,
      responseBody: body,
      responseBodySize: body.length,
      requestHeaders: {
        ...extraHeaders,
        'content-type': 'text/plain',
        'x-large': text,
        authorization: 'test-credential',
      },
      responseHeaders: { ...extraHeaders, 'content-type': 'text/plain', 'x-large': text },
    });

    for (const raw of [false, true]) {
      const preview = compressRequest(record, raw, 'redact');
      const serialized = JSON.stringify(preview);
      expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual((raw ? 64 : 24) * 1024);
      expect(serialized).not.toContain('test-signature');
      expect(serialized).not.toContain('test-credential');
      expect(preview.requestBody).toMatchObject({ format: 'text' });
      if (!raw) expect(preview.requestHeaders['content-type']).toBe('text/plain');
      expect(preview.truncations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'requestBody',
            truncated: true,
            originalBytes: body.length + 3,
            capturedBytes: body.length,
            originalChars: text.length,
          }),
          expect.objectContaining({
            field: 'responseBody',
            truncated: true,
            originalBytes: body.length,
          }),
          expect.objectContaining({ field: 'requestHeaders', truncated: true, originalItems: 103 }),
          expect.objectContaining({ field: 'rawQuery', truncated: true }),
        ]),
      );
    }
  });

  it('safely summarizes binary and invalid UTF-8 or emits bounded base64 with a local opt-in', () => {
    const body = Buffer.alloc(30_000, 0xff);
    const record = requestRecord({
      requestHeaders: { 'content-type': 'text/plain' },
      requestBody: body,
      requestBodySize: body.length,
    });
    for (const raw of [false, true]) {
      const preview = compressRequest(record, raw, 'redact');
      expect(preview.requestBody).toEqual({
        format: 'omitted',
        reason: 'Binary, encoded, or non-UTF-8 body.',
      });
      expect(preview.requestBodySize).toBe(body.length);
    }
    const preview = compressRequest(record, true, 'allow-unredacted-raw');
    expect(preview.requestBody?.format).toBe('base64');
    if (preview.requestBody?.format !== 'base64') throw new Error('Expected base64');
    const decoded = Buffer.from(preview.requestBody.value, 'base64');
    expect(decoded).toEqual(body.subarray(0, decoded.length));
    expect(decoded.length).toBeGreaterThan(0);
    expect(preview.truncations).toMatchObject([
      { field: 'requestBody', truncated: true, originalBytes: body.length },
    ]);
  });

  it('falls back to a capped, redacted JSON preview when compact structure still exceeds the budget', () => {
    const body = Buffer.from(
      JSON.stringify({
        password: 'test-credential',
        data: Array.from({ length: 20 }, () => '\\'.repeat(512)),
      }),
    );
    const preview = compressRequest(
      requestRecord({
        requestHeaders: { 'content-type': 'application/json' },
        requestBody: body,
        requestBodySize: body.length,
      }),
      false,
      'redact',
    );
    expect(preview.requestBody?.format).toBe('json-preview');
    if (preview.requestBody?.format !== 'json-preview') throw new Error('Expected a JSON preview');
    expect(preview.requestBody.value).toContain('[REDACTED]');
    expect(JSON.stringify(preview)).not.toContain('test-credential');
    expect(preview.truncations).toMatchObject([
      { field: 'requestBody', truncated: true, originalBytes: body.length },
    ]);
  });

  it.each([
    ['capture-truncated', 'application/json', '{"password":"partial-credential', true],
    ['malformed', 'application/json', '{"password":"malformed-credential', false],
    ['mislabeled', 'text/plain', '{"password":"mislabeled-credential', false],
    [
      'over budget',
      'application/json',
      `{"password":"oversize-credential","data":"${'x'.repeat(1024 * 1024)}"}`,
      false,
    ],
  ] as const)(
    'withholds %s JSON it cannot safely redact',
    (_description, mime, text, truncated) => {
      const body = Buffer.from(text);
      const record = requestRecord({
        requestHeaders: { 'content-type': mime },
        requestBody: body,
        requestBodySize: body.length + Number(truncated),
        requestBodyTruncated: truncated,
      });
      for (const raw of [false, true]) {
        const preview = compressRequest(record, raw, 'redact');
        expect(preview.requestBody?.format).toBe('omitted');
        expect(JSON.stringify(preview)).not.toContain('-credential');
      }
    },
  );

  it('recognizes mislabeled JSON and redacts form fields in default and raw previews', () => {
    const json = Buffer.from('\ufeff  [{"token":"test-json"}]');
    const form = Buffer.from('event=push&%70assword=test-form&private_key=test-key');
    const record = requestRecord({
      requestBody: json,
      requestBodySize: json.length,
      responseHeaders: { 'content-type': 'application/x-www-form-urlencoded' },
      responseBody: form,
      responseBodySize: form.length,
    });
    for (const raw of [false, true]) {
      const preview = compressRequest(record, raw, 'redact');
      expect(JSON.stringify(preview.requestBody)).toContain('[REDACTED]');
      expect(preview.responseBody).toEqual({
        format: 'text',
        value: 'event=push&%70assword=%5BREDACTED%5D&private_key=%5BREDACTED%5D',
      });
      expect(JSON.stringify(preview)).not.toContain('test-json');
    }
  });

  it('renders parsed JSON in redacted raw mode, including when no surviving value needs masking', () => {
    const text = ' { "status": "queued", "status": "delivered" }\n';
    const body = Buffer.from(text);
    const record = requestRecord({
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: body,
      requestBodySize: body.length,
    });
    expect(compressRequest(record, true, 'redact').requestBody).toEqual({
      format: 'text',
      value: '{"status":"delivered"}',
    });
    expect(compressRequest(record, true, 'allow-unredacted-raw').requestBody).toEqual({
      format: 'text',
      value: text,
    });
  });
});

describe('failure hint', () => {
  const stripeBody = { data: { object: { id: 'in_demo', customer: null } } };
  const crashed = (overrides: Parameters<typeof requestRecord>[0] = {}) =>
    requestRecord({
      responseStatus: 500,
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: Buffer.from(JSON.stringify(stripeBody)),
      requestBodySize: Buffer.byteLength(JSON.stringify(stripeBody)),
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: Buffer.from(
        JSON.stringify({ error: "Cannot read properties of null (reading 'email')" }),
      ),
      responseBodySize: 66,
      ...overrides,
    });

  it('adds a failure hint with null paths for a crashed JSON webhook', () => {
    const inspection = compressRequest(crashed(), false, 'redact');
    expect(inspection.failureHint?.possibleCausePaths).toEqual(['/data/object/customer']);
    expect(inspection.failureHint?.reason).toBe('null-access');
  });

  it('uses the HTML title as the error line', () => {
    const html = Buffer.from(
      '<!DOCTYPE html><html><head><title>Internal Server Error</title></head><body><pre>TypeError: x</pre></body></html>',
    );
    const inspection = compressRequest(
      crashed({
        responseHeaders: { 'content-type': 'text/html' },
        responseBody: html,
        responseBodySize: html.byteLength,
      }),
      false,
      'redact',
    );
    expect(inspection.failureHint?.errorLine).toBe('Internal Server Error');
  });

  it('keeps the error line redacted under allow-unredacted-raw', () => {
    const body = Buffer.from(
      JSON.stringify({
        message: 'call https://user:pw@api.test/x failed',
        token: 'fixture-secret',
      }),
    );
    const inspection = compressRequest(
      crashed({ responseBody: body, responseBodySize: body.byteLength }),
      true,
      'allow-unredacted-raw',
    );
    expect(inspection.failureHint?.errorLine).toContain('failed');
    expect(inspection.failureHint?.errorLine).not.toContain('pw@');
    expect(inspection.failureHint?.errorLine).not.toContain('fixture-secret');
  });

  it('computes the hint from a gzip request body', () => {
    const gzipped = gzipSync(JSON.stringify(stripeBody));
    const inspection = compressRequest(
      crashed({
        requestHeaders: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        requestBody: gzipped,
        requestBodySize: gzipped.byteLength,
      }),
      false,
      'redact',
    );
    expect(inspection.failureHint?.possibleCausePaths).toEqual(['/data/object/customer']);
  });

  it('uses the connection error for a capture with no response', () => {
    const inspection = compressRequest(
      requestRecord({ responseStatus: null, errorMessage: 'connect ECONNREFUSED 127.0.0.1:3000' }),
      false,
      'redact',
    );
    expect(inspection.failureHint?.errorLine).toBe('connect ECONNREFUSED 127.0.0.1:3000');
  });

  it('returns failureHint null for a 200', () => {
    expect(
      compressRequest(crashed({ responseStatus: 200 }), false, 'redact').failureHint,
    ).toBeNull();
  });
});
