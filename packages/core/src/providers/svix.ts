import { readEventField, type WebhookProvider } from './provider.js';

const signatureHeader = 'svix-signature';
const identifyingHeaders = ['svix-id', 'svix-timestamp', signatureHeader];

function hasSvixHeaders(headers: Parameters<WebhookProvider['detect']>[0]): boolean {
  return identifyingHeaders.every((header) => Object.hasOwn(headers, header));
}

export const brandedSvixProviders: WebhookProvider[] = [
  {
    name: 'clerk',
    signatureHeaders: [signatureHeader],
    detect(headers, body) {
      if (!hasSvixHeaders(headers)) return { matched: false };
      const eventType = readEventField(body, 'type');
      return eventType &&
        readEventField(body, 'object') === 'event' &&
        readEventField(body, 'instance_id')?.startsWith('ins_')
        ? { matched: true, eventType }
        : { matched: false };
    },
  },
  {
    name: 'resend',
    signatureHeaders: [signatureHeader],
    detect(headers, body) {
      if (!hasSvixHeaders(headers)) return { matched: false };
      const eventType = readEventField(body, 'type');
      return eventType?.startsWith('email.') ? { matched: true, eventType } : { matched: false };
    },
  },
];

export const svix: WebhookProvider = {
  name: 'svix',
  signatureHeaders: [signatureHeader],
  detect(headers, body) {
    if (!hasSvixHeaders(headers)) return { matched: false };
    const eventType = readEventField(body, 'type');
    return eventType === undefined ? { matched: true } : { matched: true, eventType };
  },
};
