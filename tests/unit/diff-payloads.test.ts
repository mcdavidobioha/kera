import { describe, expect, it } from 'vitest';
import type { RequestRecord } from '../../packages/mcp/src/index.js';
import { diffPayloads } from '../../packages/core/src/services/diff-payloads.js';
import { requestRecord } from '../fixtures/request-record.js';

function payload(text: string | Buffer, overrides: Partial<RequestRecord> = {}): RequestRecord {
  const body = Buffer.from(text);
  return requestRecord({ requestBody: body, requestBodySize: body.length, ...overrides });
}

describe('JSON payload diff', () => {
  it('reports nested changes using escaped JSON Pointers and array indices', () => {
    const a = payload(
      '{"event":{"name":"old","discard":7},"a/b~c":[1,{"key":"before"}],"__proto__":true}',
    );
    const b = payload('{"event":{"name":"new","created":null},"a/b~c":[1,{"key":"after"},3]}');
    expect(diffPayloads(a, b)).toEqual({
      ok: true,
      added: [
        { path: '/a~1b~0c/2', value: 3 },
        { path: '/event/created', value: null },
      ],
      removed: [
        { path: '/__proto__', value: true },
        { path: '/event/discard', value: 7 },
      ],
      changed: [
        { path: '/a~1b~0c/1/key', before: 'before', after: 'after' },
        { path: '/event/name', before: 'old', after: 'new' },
      ],
      truncated: false,
    });
  });

  it('detects changes to sensitive fields and masks both values and nested secret subtrees', () => {
    const a = payload(
      '{"token":{"hiddenBefore":"value"},"remove":{"access_token":"hidden-a"},"password":"hidden-old","unchanged":{"secret":"same"}}',
    );
    const b = payload(
      '{"token":{"hiddenAfter":"value"},"add":[{"apiKey":"hidden-b"}],"password":"hidden-new","unchanged":{"secret":"same"}}',
    );
    const result = diffPayloads(a, b);
    expect(result).toEqual({
      ok: true,
      added: [{ path: '/add', value: [{ apiKey: '[REDACTED]' }] }],
      removed: [{ path: '/remove', value: { access_token: '[REDACTED]' } }],
      changed: [
        { path: '/password', before: '[REDACTED]', after: '[REDACTED]' },
        { path: '/token', before: '[REDACTED]', after: '[REDACTED]' },
      ],
      truncated: false,
    });
    expect(JSON.stringify(result)).not.toContain('hidden');
  });

  it('compares top-level scalars and treats object key ordering as irrelevant', () => {
    expect(diffPayloads(payload('null'), payload('0'))).toMatchObject({
      ok: true,
      changed: [{ path: '', before: null, after: 0 }],
    });
    expect(diffPayloads(payload('{"b":1,"a":2}'), payload('{"a":2,"b":1}'))).toMatchObject({
      ok: true,
      added: [],
      removed: [],
      changed: [],
    });
  });

  it('masks credentials throughout both values when a nested field changes shape', () => {
    const a = payload('{"event":[{"signature":"old","private_key":"fixture-key"}]}');
    const b = payload('{"event":{"auth":{"Proxy-Authorization":"fake","cookie":"fake"}}}');

    expect(diffPayloads(a, b)).toMatchObject({
      ok: true,
      changed: [
        {
          path: '/event',
          before: [{ signature: '[REDACTED]', private_key: '[REDACTED]' }],
          after: { auth: { 'Proxy-Authorization': '[REDACTED]', cookie: '[REDACTED]' } },
        },
      ],
    });
  });

  it.each([
    ['empty', requestRecord()],
    ['binary', payload(Buffer.from([0xff, 0, 1]))],
    ['malformed', payload('{failure')],
    ['truncated', payload('{}', { requestBodyTruncated: true, requestBodySize: 3 })],
  ])('explains a %s payload without including the raw bytes', (_case, record) => {
    expect(diffPayloads(payload('{}'), record)).toMatchObject({
      ok: false,
      error: { code: 'NON_JSON_PAYLOAD', side: 'b' },
    });
  });

  it('reports declared content encodings even when the stored bytes parse as JSON', () => {
    const a = payload('{"a":1}', { requestHeaders: { 'content-encoding': 'IDENTITY' } });
    const b = payload('{"a":2}', { requestHeaders: { 'content-encoding': ['identity', 'gzip'] } });
    expect(diffPayloads(a, b)).toEqual({
      ok: false,
      error: {
        code: 'NON_JSON_PAYLOAD',
        side: 'b',
        message: 'The captured request body has a content encoding; the diff requires UTF-8 JSON.',
      },
    });
  });

  it('bounds deeply nested input and caps emitted changes', () => {
    const deep = `${'['.repeat(200)}0${']'.repeat(200)}`;
    expect(diffPayloads(payload(deep), payload('{}'))).toMatchObject({
      ok: false,
      error: { code: 'PAYLOAD_LIMIT', side: 'a' },
    });
    const entries = JSON.stringify(Array.from({ length: 250 }, () => 'test'));
    const result = diffPayloads(payload('[]'), payload(entries));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.added).toHaveLength(200);
    expect(result.added[0]).toEqual({ path: '/0', value: 'test' });
    expect(result.truncated).toBe(true);
  });
});
