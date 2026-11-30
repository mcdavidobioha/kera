# Webhook Providers

> **Status:** Planned for Milestone 6.

Kera detects webhook providers automatically from normalized request headers and payloads via the `WebhookProvider` plugin interface in `src/core/providers/`:

- **Stripe:** Detected via `stripe-signature`; extracts event `type`.
- **GitHub:** Detected via `x-github-event`; extracts event name and `action`.

Instructions for adding new providers (e.g., Clerk/Svix, Shopify, Twilio) and test fixtures will be added in Milestone 6.
