import { providers } from './providers.js';

const friendlyEvents = {
  stripe: {
    'invoice.payment_failed': 'payment failed',
    'invoice.paid': 'invoice paid',
    'checkout.session.completed': 'checkout completed',
    'customer.subscription.created': 'subscription created',
    'customer.subscription.updated': 'subscription updated',
    'customer.subscription.deleted': 'subscription deleted',
  },
  github: {
    push: 'push',
    'pull_request.opened': 'pull request opened',
    'pull_request.closed': 'pull request closed',
    'issues.opened': 'issue opened',
  },
  clerk: {
    'user.created': 'user created',
    'user.updated': 'user updated',
    'user.deleted': 'user deleted',
  },
  shopify: {
    'orders/create': 'order created',
    'orders/paid': 'order paid',
  },
};

/**
 * @param {import('@kera-internal/core').RequestListItem} request
 * @returns {{ text: string, mono: boolean }}
 */
export function rowName({ provider, eventType, method, path }) {
  const request = `${method} ${path}`;
  if (!provider) return { text: request, mono: true };
  const label = providers.get(provider)?.[0] ?? provider;
  const friendly = eventType ? (friendlyEvents[provider]?.[eventType] ?? eventType) : request;
  return { text: `${label} · ${friendly}`, mono: false };
}
