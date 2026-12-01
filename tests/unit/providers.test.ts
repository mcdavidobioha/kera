import { describe, expect, it, vi } from 'vitest';
import type { WebhookProvider } from '../../packages/core/src/providers/provider.js';
import { detectWebhook } from '../../packages/core/src/providers/registry.js';

it.each([
  ['flutterwave', { 'verif-hash': 'test' }, { event: 'charge.completed' }, 'charge.completed'],
  ['slack', { 'x-slack-signature': 'test' }, { type: 'event_callback' }, 'event_callback'],
  ['linear', { 'linear-signature': 'test' }, { type: 'Issue' }, 'Issue'],
])('labels %s signed deliveries', (provider, headers, payload, eventType) => {
  expect(detectWebhook(headers, Buffer.from(JSON.stringify(payload)))).toEqual({
    provider,
    eventType,
    signed: true,
  });
});

it.each([
  ['clerk', { type: 'user.created', object: 'event', instance_id: 'ins_fixture' }],
  ['resend', { type: 'email.delivered' }],
  ['svix', { type: 'user.created' }],
])('distinguishes %s deliveries with Svix headers', (provider, payload) => {
  expect(
    detectWebhook(
      {
        'svix-id': 'test',
        'svix-timestamp': '123',
        'svix-signature': 'test',
      },
      Buffer.from(JSON.stringify(payload)),
    ),
  ).toEqual({
    provider,
    eventType: payload.type,
    signed: true,
  });
});
import { additionalWebhooks, githubWebhook, stripeWebhook } from '../fixtures/webhooks.js';

describe('webhook provider registry', () => {
  const fixtures = [
    { provider: 'stripe', ...stripeWebhook },
    { provider: 'github', ...githubWebhook },
    ...additionalWebhooks,
  ];

  it.each(fixtures)('detects $provider and extracts the event type', (fixture) => {
    expect(detectWebhook(fixture.headers, Buffer.from(fixture.body))).toEqual({
      provider: fixture.provider,
      eventType: fixture.eventType,
      signed: true,
    });
  });

  it.each(fixtures)('keeps header detection for $provider with non-JSON input', (fixture) => {
    const headerOnly = detectWebhook(fixture.headers);
    expect(headerOnly).toMatchObject({ provider: fixture.provider, signed: true });
    expect(detectWebhook(fixture.headers, Buffer.from('not a JSON body'))).toEqual(headerOnly);
    expect(detectWebhook(fixture.headers, Buffer.from('{"incomplete":'))).toEqual(headerOnly);
  });

  it.each([
    Buffer.from('{"type":"invoice.payment_failed"'),
    Buffer.from([0xff]),
    Buffer.from('{"type":42,"action":["opened"]}'),
    Buffer.from('{"type":"   ","action":"bad\\naction"}'),
    Buffer.from('null'),
    undefined,
  ])('retains header detection without a usable JSON event field (%s)', (body) => {
    expect(detectWebhook(stripeWebhook.headers, body)).toMatchObject({
      provider: 'stripe',
      eventType: null,
    });
    expect(detectWebhook(githubWebhook.headers, body)).toMatchObject({
      provider: 'github',
      eventType: 'pull_request',
    });
  });

  it('uses no body metadata when the bytes are too large or content-encoded', () => {
    const oversizedJson = Buffer.from(`${stripeWebhook.body}${' '.repeat(1024 * 1024)}`);
    expect(detectWebhook(stripeWebhook.headers, oversizedJson).eventType).toBeNull();
    expect(
      detectWebhook(
        { ...githubWebhook.headers, 'content-encoding': 'gzip' },
        Buffer.from(githubWebhook.body),
      ).eventType,
    ).toBe('pull_request');
  });

  it('recognizes unsigned GitHub requests and legacy GitHub signature headers', () => {
    expect(detectWebhook({ 'x-github-event': 'push' })).toEqual({
      provider: 'github',
      eventType: 'push',
      signed: false,
    });
    expect(
      detectWebhook({
        'x-github-event': ['push'],
        'x-hub-signature': 'sha1=synthetic-github-signature',
      }),
    ).toEqual({ provider: 'github', eventType: 'push', signed: true });
    expect(detectWebhook({ 'x-github-event': ['push', 'ping'] })).toEqual({
      provider: 'github',
      eventType: null,
      signed: false,
    });
  });

  it('does not classify ordinary JSON traffic without a provider header', () => {
    expect(
      detectWebhook({ 'content-type': 'application/json' }, Buffer.from(stripeWebhook.body)),
    ).toEqual({ provider: null, eventType: null, signed: false });
  });

  it('requires all three branded Svix headers and handles ambiguous or unsigned Shopify topics', () => {
    expect(detectWebhook({ 'svix-signature': 'synthetic-svix-signature' }).provider).toBeNull();
    expect(detectWebhook({ 'x-shopify-topic': ['orders/create', 'orders/updated'] })).toEqual({
      provider: 'shopify',
      eventType: null,
      signed: false,
    });
    expect(detectWebhook({ 'x-shopify-topic': 'orders/create' })).toEqual({
      provider: 'shopify',
      eventType: 'orders/create',
      signed: false,
    });
  });

  it('requires both Lemon Squeezy headers and a usable event name', () => {
    expect(detectWebhook({ 'x-signature': 'synthetic-unrelated-signature' }).provider).toBeNull();
    expect(detectWebhook({ 'x-event-name': 'order_created' }).provider).toBeNull();
    expect(
      detectWebhook({ 'x-event-name': ' ', 'x-signature': 'synthetic-signature' }).provider,
    ).toBeNull();
  });

  it('uses the first match and accepts an ordered list of additional implementations', () => {
    expect(detectWebhook({ ...githubWebhook.headers, ...stripeWebhook.headers }).provider).toBe(
      'stripe',
    );
    const skipped: WebhookProvider = { name: 'skip', detect: () => ({ matched: false }) };
    const matched: WebhookProvider = {
      name: 'custom',
      detect: () => ({ matched: true, eventType: 'test.event' }),
    };
    const unreachable = vi.fn<WebhookProvider['detect']>();
    expect(
      detectWebhook({}, undefined, [skipped, matched, { name: 'last', detect: unreachable }]),
    ).toEqual({ provider: 'custom', eventType: 'test.event', signed: false });
    expect(unreachable).not.toHaveBeenCalled();
  });
});
