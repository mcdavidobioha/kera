import { isEventLabel, singleHeader, type WebhookProvider } from './provider.js';

const signatureHeader = 'x-signature';

export const lemonsqueezy: WebhookProvider = {
  name: 'lemonsqueezy',
  signatureHeaders: [signatureHeader],
  detect(headers) {
    if (!Object.hasOwn(headers, signatureHeader)) return { matched: false };
    const eventType = singleHeader(headers, 'x-event-name');
    return isEventLabel(eventType) ? { matched: true, eventType } : { matched: false };
  },
};
