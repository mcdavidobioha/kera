import { isEventLabel, readEventField, singleHeader, type WebhookProvider } from './provider.js';

const eventHeader = 'x-github-event';

export const github: WebhookProvider = {
  name: 'github',
  signatureHeaders: ['x-hub-signature-256', 'x-hub-signature'],
  detect(headers, body) {
    if (!Object.hasOwn(headers, eventHeader)) return { matched: false };
    const event = singleHeader(headers, eventHeader);
    if (!isEventLabel(event)) return { matched: true };
    const action = readEventField(body, 'action');
    return { matched: true, eventType: action === undefined ? event : `${event}.${action}` };
  },
};
