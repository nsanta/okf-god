---
type: Reference
title: API changelog
description: "The dated, reverse-chronological record of changes to the Northwind Payments public API surface."
tags: [api, changelog, reference]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-05-18" }
---

# API changelog

Changes to the public API are recorded here, newest first. Every entry states
what changed, for whom it matters, and where the durable documentation
lives. Behavior changes are announced here before they land in the sandbox,
and breaking changes land only under the deprecation rules of
[Deprecating the v1 API](../decisions/deprecate-v1-api.md).

## 2026-05-18

- The response timeout webhook endpoints must meet was tightened, so that a
  slow endpoint stops holding delivery workers. The current value and its
  rationale are in
  [Creating webhook subscriptions](../guides/webhook-subscriptions.md);
  integrations that held connections open while processing should move
  processing behind an acknowledgment.
- The `payout.failed` payload now carries the rail's raw rejection detail
  alongside the normalized reason, for integrations that reconcile against
  the rail's own reference.

## 2026-04-21

- List endpoints for settlements and payouts accept the cursor pagination
  scheme described in
  [Paginating list endpoints](../guides/paginating-list-endpoints.md). Offset
  parameters on those endpoints keep working but are no longer advertised in
  the reference.
- The [Errors and retries](../guides/errors-and-retries.md) guide and the
  error table in [Error codes](./error-codes.md) now describe the
  `state_conflict` code, previously returned under a generic conflict code.

## 2026-03-16

- The default request budget was raised for all clients, and per-client
  overage headers are now returned on every 429. The current budget and how
  throttling is applied are documented in
  [API rate limits (v2)](../decisions/api-rate-limits-v2.md).
- Dispute events became a subscribable event family: endpoints can now
  subscribe to chargeback state changes the same way they subscribe to
  payment and payout events, via
  [Creating webhook subscriptions](../guides/webhook-subscriptions.md).

## 2026-02-09

- Webhook deliveries now carry the delivery attempt count as a header, so a
  receiver can treat redeliveries differently from first attempts. The
  signature scheme is unchanged; verification is unaffected and covered in
  [HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md).
- The sandbox gained payout destination flags that force submission failures,
  matching the simulation of payment outcomes; see
  [Using the sandbox](../guides/using-the-sandbox.md).

## 2026-01-14

- `POST /v2/payment_intents` accepts the `Idempotency-Key` header on all
  money-moving endpoints, not only on capture. The key discipline is in
  [Idempotent payments](../guides/idempotent-payments.md).
- Error responses for v2 endpoints always parse into the single envelope of
  the [Error code taxonomy](../decisions/error-code-taxonomy.md) decision;
  clients no longer need per-endpoint fallbacks.

## 2025-11-20

- The `/v2` surface reached general availability, with the v1 surface on the
  retirement clock set by
  [Deprecating the v1 API](../decisions/deprecate-v1-api.md). Integrations
  still calling `/v1` should read that decision's timeline and migrate; v1
  responses do not follow the v2 error envelope.

## Keeping up

Sandbox behavior changes one release ahead of production, so a client that
passes its integration tests in the sandbox is testing the next production
behavior, not the current one. Subscribe to the payment and payout event
types to see payload changes arrive as data before your parser meets them in
production. Questions about an entry go through the support channel with the
`request_id` of an affected call attached.

Entries older than the ones listed here described the v1 surface and were
archived with it; the v1 retirement follows the timeline in
[Deprecating the v1 API](../decisions/deprecate-v1-api.md).
