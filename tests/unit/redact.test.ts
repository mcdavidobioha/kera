import { describe, expect, it } from 'vitest';
import {
  parseRedactedJson,
  redactHeaders,
  redactQuery,
} from '../../packages/core/src/redaction/redact.js';

const mask = '[REDACTED]';

describe('redaction', () => {
  it('normalizes header names and masks sensitive values without flattening repeated lines', () => {
    const headers = {
      Authorization: 'Bearer fake',
      'Proxy-Authorization': 'Basic fake',
      Cookie: 'session=fake',
      'Set-Cookie': ['a=1', 'b=2'],
      'set-cookie': 'c=3',
      'X-Api-Key': 'fake',
      'X-Auth-Token': 'fake',
      'X-Access-Token': 'fake',
      'API-Key': 'fake',
      'X-Secret-Key': 'fake',
      'X-Refresh-Token-Hint': ['fake'],
      'X-Client-Password': 'fake',
      'Stripe-Signature': 'fake',
      'X-Hub-Signature-256': 'fake',
      'X-GitHub-Event': 'push',
      'Content-Type': 'application/json',
      'X-Repeat': ['one', 'two'],
    };

    const result = redactHeaders(headers);
    expect(result).toEqual({
      authorization: mask,
      'proxy-authorization': mask,
      cookie: mask,
      'set-cookie': [mask, mask, mask],
      'x-api-key': mask,
      'x-auth-token': mask,
      'x-access-token': mask,
      'api-key': mask,
      'x-secret-key': mask,
      'x-refresh-token-hint': [mask],
      'x-client-password': mask,
      'stripe-signature': mask,
      'x-hub-signature-256': mask,
      'x-github-event': 'push',
      'content-type': 'application/json',
      'x-repeat': ['one', 'two'],
    });
    expect(redactHeaders(headers)).toEqual(result);
    expect(result['x-repeat']).not.toBe(headers['X-Repeat']);
    expect(headers['Set-Cookie']).toEqual(['a=1', 'b=2']);
  });

  it('masks encoded, mixed-case, and repeated query names without re-encoding other values', () => {
    const names = [
      '%74OkEn',
      'token',
      'access_token',
      'refresh-token',
      'api_key',
      'apikey',
      'private_key',
      'CLIENT_SECRET',
      'secret',
      'password',
      'passwd',
      'authorization',
      'sig',
      'signature',
    ];
    const query = names.map((name) => `${name}=fake=value;extra`).join('&');
    expect(redactQuery(`keep=%2b+%20&&${query}&flag&empty=&`)).toBe(
      `keep=%2b+%20&&${names.map((name) => `${name}=%5BREDACTED%5D`).join('&')}&flag&empty=&`,
    );
  });

  it('masks secret keys recursively in JSON objects and arrays, including escaped name characters', () => {
    const result = parseRedactedJson(
      '{"items":[{"PASSword":"fake","pass\\u0077d":"fake","secret":null},{"token":{"value":"fake"}},' +
        '[{"access_token":"fake","refresh-token":"fake","api_key":"fake","apiKey":"fake","private_key":"fake",' +
        '"client_secret":"fake","Authorization":["fake"],"event":"kept"}]],"__proto__":{"token":"fake"}}',
    );
    expect(result).toEqual({
      items: [
        { PASSword: mask, passwd: mask, secret: mask },
        { token: mask },
        [
          {
            access_token: mask,
            'refresh-token': mask,
            api_key: mask,
            apiKey: mask,
            private_key: mask,
            client_secret: mask,
            Authorization: mask,
            event: 'kept',
          },
        ],
      ],
      ['__proto__']: { token: mask },
    });
  });
});
