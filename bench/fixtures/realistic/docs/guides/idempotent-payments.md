---
type: Guide
title: Idempotent payments
description: "How to write payment requests that are safe to retry without creating duplicate charges."
tags: [payments, idempotency, api]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-01-20" }
---

# Idempotent payments

Any payment request can be interrupted: a socket closes mid-response, a pod
rolls during a deploy, a retry loop fires one time too many. The
[Payment Gateway](../services/payment-gateway.md) guards against duplicate
side effects with idempotency keys. This guide shows how to send keyed
requests, what the gateway returns when a request is replayed, and how to
respond to the conflict cases.

## Before you start

- A bearer token with the `payments:write` scope.
- A way to generate a stable key per logical operation, decided when the user acts rather than when the request is sent.
- The data-model view of a key, if you want it, is in the
  [Idempotency Key](../reference/idempotency-key.md) reference entry.

## How idempotency works

Send an `Idempotency-Key` header with the first request. The gateway executes
the operation and stores the response under that key. When the same key
arrives again - from your retry loop, a second worker, or a user double-click -
the gateway does not execute the operation again. It returns the stored
response and marks the replay in a response header.

### Scope of a key

A key belongs to the endpoint path it was first used on and to the merchant
account named in the token. Reusing a key on a different endpoint is an error,
not a replay. Generate one key per logical operation: a batch import is many
operations, and each of them gets its own key.

### What gets stored

The gateway stores the first response - status code, the headers that are
part of the contract, and the JSON body - kept
for a retention window (see the Payment Gateway page). While the first request
with a key is still executing, later requests with the same key wait and then
receive its result. Once the window passes, the key is forgotten and a replay
executes as a brand-new request, so choose keys that stay stable for at least
as long as your slowest plausible retry.

## Steps

1. Decide the key when the operation is initiated, not when the HTTP request is built, so that retries across processes share it.
2. Send the request with the key and the full body.
3. On a network error or a 5xx response, retry with the same key and a field-identical body.
4. On a 409 conflict, stop. A conflict means the key already produced a different result, and retrying will not change it. Reconcile against your own records before doing anything else.

## Examples

```bash
curl -X POST https://api.northwindpayments.example/v2/payment_intents \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Idempotency-Key: 7c9e6679-7425-40de-944b-e07fc1f90ae7" \
  -d amount=12500 \
  -d currency=USD \
  -d merchant_account=ma_nwpr_2Xk9
```

The first call creates the payment intent and stores the response under the
key. A retry with the same key returns the same body:

```json
{
  "id": "pi_5QnWvT8sLd",
  "object": "payment_intent",
  "amount": 12500,
  "currency": "USD",
  "status": "succeeded",
  "merchant_account": "ma_nwpr_2Xk9"
}
```

The replay carries `Idempotency-Replayed: true`, so a client can tell a fresh
creation from a stored answer without keeping any state of its own.

## Reading conflicts

The same key with a different body is a conflict: the gateway answers 409 with
the standard error envelope and does not return the stored response. In
practice this almost always means a retry path rebuilt the request instead of
reusing it.

| Scenario | Response | What to do |
| --- | --- | --- |
| First request with a new key | 2xx, executed | Persist the key alongside the result |
| Same key, same body | 2xx, stored response returned | Treat as success; the operation ran exactly once |
| Same key, different body | 409 conflict | Stop retrying; the bodies must match field for field |
| Key reused on another endpoint | 409 conflict | One key per logical operation, per endpoint |
| Key presented after it expired | 2xx, executed again | Expect a new side effect; lengthen your key lifetime |

## Common pitfalls

- Generating the key inside the retry loop: every attempt then looks new, and duplicates become possible exactly when things are already failing.
- Reusing one key for a whole batch: a batch is many logical operations, and each needs its own key to be individually replayable.
- Treating a conflict as a transport error: conflicts are answers, not failures, and they do not resolve by retrying harder.

## Limits and retention

- Idempotency applies to the POST endpoints that create or move money; GET requests are naturally safe to repeat.
- How long stored responses are kept is documented on the Payment Gateway page; design keys to outlive every plausible retry rather than relying on the exact figure.
- Keys are scoped per merchant account; the same key under two accounts is two independent operations.

## History

- 2026-01: rewrote the conflict table after the gateway started returning structured conflict responses.
- 2025-11: first version.
