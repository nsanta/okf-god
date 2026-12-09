---
type: Guide
title: Using the sandbox
description: "How to integrate against the Northwind Payments sandbox before touching live money."
tags: [sandbox, api, testing]
status: stable
generated: { by: "northwind-docs/devex", at: "2025-12-09" }
---

# Using the sandbox

The sandbox is a full copy of the Payments API that moves no real money. It
has its own base URL, its own keys, and its own data; nothing you do there can
affect production balances. Build and test your integration entirely in the
sandbox before requesting live keys.

## Before you start

- A sandbox account on the developer portal; it is separate from your production account.
- A sandbox secret key, which starts with `sk_test_`. Production keys start with `sk_live_` and are rejected by the sandbox.
- The sandbox base URL: `https://sandbox.api.northwindpayments.example`.

## What the sandbox isolates

Requests to the sandbox never reach a bank, a card network, or the live
ledger. Balances, payouts, and ledger entries exist only inside the sandbox.
Webhooks fire from the sandbox dispatcher to the endpoints you register there,
using the same signature scheme as production, so your verification code is
exercised for real.

## Steps

### Get keys and authenticate

Create the key on the portal and pass it as a bearer credential on every
call. The key below is an example shape; generate your own on the portal:

```bash
curl -X POST https://sandbox.api.northwindpayments.example/v2/payment_intents \
  -H "Authorization: Bearer sk_test_nwpr_5Kq82LmXf3Vt" \
  -d amount=4200 \
  -d currency=USD
```

The response carries the same shape as production:

```json
{
  "id": "pi_2KdRnT8vQm",
  "object": "payment_intent",
  "amount": 4200,
  "currency": "USD",
  "status": "requires_confirmation"
}
```

### Simulate outcomes

The sandbox cannot call a real issuer or a real bank, so outcomes are driven
by inputs instead:

- Payments accept a `simulate` field with the values `succeeded`, `declined`,
  or `insufficient_funds`. Omit it and the sandbox applies its default
  outcome, so a plain happy path costs nothing to script.
- Payout destinations created with the test flag fail at submission, which
  exercises the payout.failed path and the retry behavior around it.
- Sandbox webhook endpoints can point at your local machine through a tunnel,
  so signature verification runs against deliveries shaped exactly like live
  ones.

### Exercise webhooks

Register a webhook subscription in the sandbox exactly as in production; see
[Creating webhook subscriptions](./webhook-subscriptions.md). The sandbox
dispatcher signs deliveries with the scheme in
[HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md) and
enforces the same delivery contract as the live one, including the response
budget, so a handler that passes in the sandbox is fit for production traffic.

### Walk the go-live checklist

Before swapping the base URL and keys for production, run the same list the
developer portal uses for live-key approval:

- Signature verification rejects a delivery with a tampered body, not just the happy path.
- A replayed payment creation with the same idempotency key returns the stored response; see [Idempotent payments](./idempotent-payments.md).
- A cursor walk survives a process restart and resumes where it stopped; see [Paginating list endpoints](./paginating-list-endpoints.md).
- 429 handling backs off and resumes; the sandbox throttles like production, so your backoff code is exercised for real.
- A forced payout failure lands in your payout.failed handler and does not resubmit itself.

A test that only ever passes tells you nothing about the paths that page
on-call at 2 a.m.; the checklist exists to run those paths first, in an
environment where the cost of being wrong is a re-run, not a refund.

## Differences from production

| Aspect | Sandbox | Production |
| --- | --- | --- |
| Base URL | https://sandbox.api.northwindpayments.example | https://api.northwindpayments.example |
| Keys | sk_test_ prefix | sk_live_ prefix |
| Money | never moves | real funds |
| Outcomes | driven by the simulate field and test destinations | driven by issuers, banks, and real risk |
| Data lifetime | purged on a fixed schedule | retained per the data policy |

## Limits and retention

- Sandbox data is retained 30 days and then purged automatically; export anything you need to keep before it goes.
- The sandbox enforces the same request budget as production, so your backoff and rate-limit handling are exercised, not just compiled.
- Sandbox webhooks deliver with the same contract as production; use them to test signature verification end to end.
- Test data is shared per sandbox account, so two of your own environments can see each other's objects; prefix object references per environment if that matters to you.

## History

- 2025-12: first version; documented the simulate field and the retention schedule.
