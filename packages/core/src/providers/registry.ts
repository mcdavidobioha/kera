import type { HeaderMap } from '../capture/types.js';
import { github } from './github.js';
import { lemonsqueezy } from './lemonsqueezy.js';
import { paddle } from './paddle.js';
import { paystack } from './paystack.js';
import type { WebhookProvider } from './provider.js';
import { shopify } from './shopify.js';
import { stripe } from './stripe.js';
import { svix } from './svix.js';
import { twilio } from './twilio.js';

const builtInProviders: readonly WebhookProvider[] = [
  stripe,
  github,
  shopify,
  svix,
  twilio,
  paystack,
  paddle,
  lemonsqueezy,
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
