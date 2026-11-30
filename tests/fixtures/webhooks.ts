// All payload fields and signature placeholders are synthetic and non-authenticating.
export const stripeWebhook = {
  headers: {
    'content-type': 'application/json',
    'stripe-signature': 't=0,v1=synthetic-stripe-signature',
  },
  body: '{\n  "type": "invoice.payment_failed",\n  "data": {"object": {"id": "synthetic-invoice"}}\n}',
  eventType: 'invoice.payment_failed',
};

export const githubWebhook = {
  headers: {
    'content-type': 'application/json',
    'x-github-event': 'pull_request',
    'x-hub-signature-256': 'sha256=synthetic-github-signature',
  },
  body: '{"action":"opened","number":1,"pull_request":{"title":"Synthetic change"}}',
  eventType: 'pull_request.opened',
};

export const additionalWebhooks = [
  {
    provider: 'shopify',
    headers: {
      'content-type': 'application/json',
      'x-shopify-topic': 'orders/create',
      'x-shopify-hmac-sha256': 'synthetic-shopify-hmac',
    },
    signatureHeader: 'x-shopify-hmac-sha256',
    body: '{"id":"synthetic-order"}',
    eventType: 'orders/create',
  },
  {
    provider: 'svix',
    headers: {
      'content-type': 'application/json',
      'svix-id': 'synthetic-delivery',
      'svix-timestamp': '0',
      'svix-signature': 'v1,synthetic-svix-signature',
    },
    signatureHeader: 'svix-signature',
    body: '{"type":"user.created","object":"event","data":{"id":"synthetic-user"}}',
    eventType: 'user.created',
  },
  {
    provider: 'twilio',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': 'synthetic-twilio-signature',
    },
    signatureHeader: 'x-twilio-signature',
    body: 'MessageSid=synthetic-message&MessageStatus=delivered',
    eventType: null,
  },
  {
    provider: 'paystack',
    headers: {
      'content-type': 'application/json',
      'x-paystack-signature': 'synthetic-paystack-signature',
    },
    signatureHeader: 'x-paystack-signature',
    body: '{"event":"charge.success","data":{"reference":"synthetic-charge"}}',
    eventType: 'charge.success',
  },
  {
    provider: 'paddle',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': 'ts=0;h1=synthetic-paddle-signature',
    },
    signatureHeader: 'paddle-signature',
    body: '{"event_type":"transaction.completed","data":{"id":"synthetic-transaction"}}',
    eventType: 'transaction.completed',
  },
  {
    provider: 'lemonsqueezy',
    headers: {
      'content-type': 'application/json',
      'x-event-name': 'order_created',
      'x-signature': 'synthetic-lemonsqueezy-signature',
    },
    signatureHeader: 'x-signature',
    body: '{"meta":{"event_name":"order_created"},"data":{"id":"synthetic-order"}}',
    eventType: 'order_created',
  },
] as const;
