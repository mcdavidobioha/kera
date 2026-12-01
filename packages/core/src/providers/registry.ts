import type { HeaderMap } from '../capture/types.js';
import { github } from './github.js';
import { lemonsqueezy } from './lemonsqueezy.js';
import { paddle } from './paddle.js';
import { paystack } from './paystack.js';
import { readEventField, signedProvider, type WebhookProvider } from './provider.js';
import { shopify } from './shopify.js';
import { stripe } from './stripe.js';
import { brandedSvixProviders, svix } from './svix.js';
import { twilio } from './twilio.js';

const builtInProviders: readonly WebhookProvider[] = [
  stripe,
  github,
  shopify,
  ...brandedSvixProviders,
  svix,
  twilio,
  paystack,
  paddle,
  lemonsqueezy,
  signedProvider('slack', 'x-slack-signature', 'type'),
  signedProvider('linear', 'linear-signature', 'type'),
  {
    name: 'flutterwave',
    signatureHeaders: ['flutterwave-signature', 'verif-hash'],
    detect(headers, body) {
      if (!this.signatureHeaders?.some((header) => Object.hasOwn(headers, header))) {
        return { matched: false };
      }
      const eventType = readEventField(body, 'type') ?? readEventField(body, 'event');
      return eventType ? { matched: true, eventType } : { matched: true };
    },
  },
];
const maxEventBodyBytes = 1024 * 1024;

export function detectWebhook(
  headers: HeaderMap,
  body?: Uint8Array,
  providers: readonly WebhookProvider[] = builtInProviders,
): { provider: string | null; eventType: string | null; signed: boolean } {
  const jsonBody =
    body !== undefined &&
    body.byteLength <= maxEventBodyBytes &&
    [headers['content-encoding'] ?? 'identity']
      .flat()
      .every((value) => value.trim().toLowerCase() === 'identity')
      ? body
      : undefined;

  for (const provider of providers) {
    const result = provider.detect(headers, jsonBody);
    if (!result.matched) continue;
    return {
      provider: provider.name,
      eventType: result.eventType ?? null,
      signed: provider.signatureHeaders?.some((header) => Object.hasOwn(headers, header)) ?? false,
    };
  }
  return { provider: null, eventType: null, signed: false };
}
