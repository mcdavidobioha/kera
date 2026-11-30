import { readEventField, type WebhookProvider } from './provider.js';

const signatureHeader = 'svix-signature';
const identifyingHeaders = ['svix-id', 'svix-timestamp', signatureHeader];

export const svix: WebhookProvider = {
  name: 'svix',
  signatureHeaders: [signatureHeader],
  detect(headers, body) {
    if (!identifyingHeaders.every((header) => Object.hasOwn(headers, header))) {
      return { matched: false };
    }
    const eventType = readEventField(body, 'type');
    return eventType === undefined ? { matched: true } : { matched: true, eventType };
  },
};
