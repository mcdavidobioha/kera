import { describe, expect, it } from 'vitest';
import { failureHint } from '../../packages/core/src/compression/failure-hint.js';

const crash = { responseStatus: 500, errorMessage: null, responseText: null };

describe('failureHint', () => {
  it('returns null for successful responses', () => {
    expect(
      failureHint({ ...crash, responseStatus: 200, responseJson: { error: 'x' }, requestJson: {} }),
    ).toBeNull();
  });

  it('returns null when no error line can be found', () => {
    expect(
      failureHint({
        ...crash,
        responseJson: { ok: false },
        responseText: '  \n ',
        requestJson: {},
      }),
    ).toBeNull();
  });

  it('marks null fields when the error reads a property of null', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { error: "Cannot read properties of null (reading 'email')" },
      requestJson: { data: { object: { id: 'in_demo', customer: null } } },
    });
    expect(hint).toEqual({
      errorLine: "Cannot read properties of null (reading 'email')",
      possibleCausePaths: ['/data/object/customer'],
      reason: 'null-access',
    });
  });

  it('marks keys named in the error', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { message: 'Missing field `amount`' },
      requestJson: { items: [{ amount: 1 }] },
    });
    expect(hint?.possibleCausePaths).toEqual(['/items/0/amount']);
    expect(hint?.reason).toBe('key-named-in-error');
  });

  it('reads the key after "reading"', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { error: 'TypeError reading email' },
      requestJson: { user: { email: 'a@b.test' } },
    });
    expect(hint?.possibleCausePaths).toEqual(['/user/email']);
  });

  it('prefers error, message, error.message, detail, title in that order', () => {
    const line = (responseJson: unknown) =>
      failureHint({ ...crash, responseJson, requestJson: undefined })?.errorLine;
    expect(
      line({ title: 't', detail: 'd', error: { message: 'em' }, message: 'm', error2: 1 }),
    ).toBe('m');
    expect(line({ title: 't', detail: 'd', error: { message: 'em' } })).toBe('em');
    expect(line({ title: 't', detail: 'd' })).toBe('d');
    expect(line({ title: 't' })).toBe('t');
  });

  it('puts rule 1 paths before rule 2, de-duplicates and caps at 5', () => {
    const requestJson = {
      a: null,
      b: null,
      c: null,
      d: null,
      e: null,
      f: null,
      g: null,
      email: 'x',
    };
    const hint = failureHint({
      ...crash,
      responseJson: { error: "Cannot read properties of null (reading 'email') and 'a'" },
      requestJson,
    });
    expect(hint?.possibleCausePaths).toHaveLength(5);
    expect(hint?.possibleCausePaths).toEqual(['/a', '/b', '/c', '/d', '/e']);
    expect(hint?.reason).toBe('null-access');
  });

  it('takes the first text line, and the connection error for no response', () => {
    expect(
      failureHint({
        ...crash,
        responseJson: undefined,
        responseText: '\n  boom here \nstack',
        requestJson: undefined,
      })?.errorLine,
    ).toBe('boom here');
    expect(
      failureHint({
        responseStatus: null,
        errorMessage: 'connect ECONNREFUSED 127.0.0.1:3000',
        responseText: null,
        responseJson: undefined,
        requestJson: undefined,
      })?.errorLine,
    ).toBe('connect ECONNREFUSED 127.0.0.1:3000');
  });

  it('returns null for no status and no error message', () => {
    expect(
      failureHint({
        responseStatus: null,
        errorMessage: null,
        responseText: null,
        responseJson: undefined,
        requestJson: undefined,
      }),
    ).toBeNull();
  });

  it('caps the error line at 200 characters', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { error: 'x'.repeat(500) },
      requestJson: undefined,
    });
    expect(hint?.errorLine).toHaveLength(200);
  });

  it('redacts credentials in URLs inside the error line', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { message: 'call https://user:pw@api.test/x failed' },
      requestJson: undefined,
    });
    expect(hint?.errorLine).not.toContain('pw@');
  });

  it('never marks redacted or sensitive keys', () => {
    expect(
      failureHint({
        ...crash,
        responseJson: { error: "bad 'token'" },
        requestJson: { token: '[REDACTED]', nested: { password: null } },
      })?.possibleCausePaths,
    ).toEqual([]);
    expect(
      failureHint({
        ...crash,
        responseJson: { error: "Cannot read properties of null (reading 'x')" },
        requestJson: { password: null, ok: null },
      })?.possibleCausePaths,
    ).toEqual(['/ok']);
  });

  it('escapes JSON Pointer segments', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { error: 'Cannot read properties of null' },
      requestJson: { 'a/b~c': null },
    });
    expect(hint?.possibleCausePaths).toEqual(['/a~1b~0c']);
  });

  it('returns no paths for a non-JSON request body', () => {
    const hint = failureHint({
      ...crash,
      responseJson: { error: 'Cannot read properties of null' },
      requestJson: undefined,
    });
    expect(hint?.possibleCausePaths).toEqual([]);
    expect(hint?.reason).toBeNull();
  });

  it('stops walking hostile bodies', () => {
    let deep: unknown = null;
    for (let depth = 0; depth < 200; depth += 1) deep = { n: deep };
    const wide = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${String(i)}`, i]));
    const started = Date.now();
    const hint = failureHint({
      ...crash,
      responseJson: { error: 'Cannot read properties of null' },
      requestJson: { deep, wide },
    });
    expect(hint?.possibleCausePaths).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
