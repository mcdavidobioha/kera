# Webhook Providers

Kera labels incoming captures and replay captures using request headers and, where applicable, the
body. This is a debugging aid: provider labels do not authenticate the sender. Kera forwards and
stores the original request bytes and does not verify or regenerate provider signatures.

| `provider`     | Match (normalized request headers)                                        | `eventType`                                                                                              |
| -------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `stripe`       | `stripe-signature`                                                        | JSON `type`, e.g. `invoice.payment_failed`                                                               |
| `github`       | `x-github-event`                                                          | Event header plus JSON `action` if present, e.g. `pull_request.opened`; otherwise the event header alone |
| `shopify`      | `x-shopify-topic`                                                         | Topic header, e.g. `orders/create`                                                                       |
| `clerk`        | Svix signature headers, JSON `object: "event"`, and a Clerk `instance_id` | JSON `type`, e.g. `user.created`                                                                         |
| `resend`       | Svix signature headers and a JSON `email.*` event type                    | JSON `type`, e.g. `email.delivered`                                                                      |
| `svix`         | `svix-id`, `svix-timestamp`, and `svix-signature`                         | JSON `type` for other Svix deliveries                                                                    |
| `twilio`       | `x-twilio-signature`                                                      | `null`; callback types vary by Twilio product                                                            |
| `paystack`     | `x-paystack-signature`                                                    | JSON `event`, e.g. `charge.success`                                                                      |
| `paddle`       | `paddle-signature`                                                        | JSON `event_type`, e.g. `transaction.completed`                                                          |
| `lemonsqueezy` | `x-signature` and a usable `x-event-name`                                 | Event header, e.g. `order_created`                                                                       |
| `slack`        | `x-slack-signature`                                                       | JSON `type`, e.g. `event_callback`                                                                       |
| `linear`       | `linear-signature`                                                        | JSON `type`, e.g. `Issue`                                                                                |
| `flutterwave`  | `flutterwave-signature` or legacy `verif-hash`                            | JSON `type` or `event`                                                                                   |

The registry tries providers in table order; the first match wins. Unrecognized requests have
`provider: null` and `eventType: null`. A matched provider is still stored when its event label is
unavailable. Kera only reads body metadata from complete UTF-8 JSON bodies up to 1 MiB with
no content encoding other than `identity`. Malformed JSON, invalid event labels,
and incomplete bodies fall back to header metadata. Repeated event headers are not used as
labels. Existing captures are not relabeled.

## Filter captures and replay signed deliveries

Call `list_requests` with `{"provider":"stripe","limit":10}` to see matching captures, then pass
a returned `id` to `inspect_request`. Filter values are exact, lowercase provider names.
Captured signature headers are masked by default in agent-facing inspection.

To keep a complete signed body intact, omit `override_body` from `replay_request`. If a replay
attempts to send a changed or removed signed body, or replaces one marked as truncated,
the result includes `warnings[]` with code `SIGNATURE_MAY_BE_INVALID`. Warnings are
based on the original capture's headers. Kera has not re-signed the replacement, so upstream
verification may fail. GitHub uses `x-hub-signature-256` or legacy
`x-hub-signature` to identify signed deliveries; Shopify uses `x-shopify-hmac-sha256`. The
remaining providers use the signature headers shown in the table. Even unchanged bytes
may fail verification if the provider checks timestamps or the original delivery URL.

## Add a provider

1. Add a module in [`packages/core/src/providers/`](../packages/core/src/providers/) implementing `WebhookProvider`.
   `detect(headers, body?)` receives lowercase, multi-value headers and optional captured bytes.
   Return `{ matched: false }` for unrelated requests and `{ matched: true, eventType? }` for a
   match. Keep labels bounded, and handle absent or malformed bodies.
2. If the provider sends signatures, declare the lowercase `signatureHeaders` and verify that
   [centralized redaction](../packages/core/src/redaction/redact.ts) masks them.
3. Register the implementation in [`registry.ts`](../packages/core/src/providers/registry.ts) in the
   desired precedence order. Use only synthetic payloads and non-authenticating signature
   placeholders in fixtures and matching tests.
