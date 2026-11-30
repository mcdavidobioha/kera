import { singleHeader, type WebhookProvider } from './provider.js';

const topicHeader = 'x-shopify-topic';
const topicPattern = /^[a-z0-9_]{1,63}\/[a-z0-9_]{1,63}$/;

export const shopify: WebhookProvider = {
  name: 'shopify',
  signatureHeaders: ['x-shopify-hmac-sha256'],
  detect(headers) {
    if (!Object.hasOwn(headers, topicHeader)) return { matched: false };
    const topic = singleHeader(headers, topicHeader);
    return topic !== undefined && topicPattern.test(topic)
      ? { matched: true, eventType: topic }
      : { matched: true };
  },
};
