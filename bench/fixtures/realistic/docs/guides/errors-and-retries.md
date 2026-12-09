---
type: Guide
title: Errors and retries
description: "How the Northwind Payments API reports errors and when it is safe to retry a failed request."
tags: [api, errors, reliability]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-02-17" }
---

# Errors and retries

Every error the API returns follows one envelope, so a client can decide what
to do without parsing per-endpoint shapes. This guide explains the envelope,
which classes are safe to retry, and how to back off when the answer is "not
yet".

## The error envelope

Errors return a JSON body with a single `error` object. The class (`type`),
the stable machine code (`code`), a human message, and a `retryable` flag are
always present. The field list is normative in the
[Error code taxonomy](../decisions/error-code-taxonomy.md) decision, and the
full, current list of codes lives in the
[Error codes](../reference/error-codes.md) reference.

## Classes and what they mean

| HTTP status | Class | Retryable | Typical cause and fix |
| --- | --- | --- | --- |
| 400 | request | no | The body failed validation; fix the fields the message names |
| 401 | authentication | no | The token is missing, expired, or wrong for the environment |
| 403 | permission | no | The token lacks the scope; request the right scope |
| 404 | not_found | no | The identifier does not exist or belongs to another account |
| 409 | conflict | usually no | A concurrent write or a reused idempotency key; reconcile, do not repeat |
| 429 | rate_limited | yes, later | The client exceeded its budget; back off and honor Retry-After |
| 500, 502, 503 | processing | yes | A Northwind-side fault; retry with backoff and a fresh idempotency key |

The classes are defined once, in the taxonomy, and every endpoint uses the
same mapping. If a response ever arrives that does not parse into the
envelope, treat it as a 500-class failure and report it; it is a bug on our
side, not something your client should learn to parse.

## Retrying safely

A retryable error is an invitation, not a promise. Before retrying:

- Retry POSTs that move money only with the same idempotency key; see
  [Idempotent payments](./idempotent-payments.md) for the key discipline.
- Back off exponentially and add jitter, so a fleet of workers does not
  stampede the same endpoint the moment it recovers.
- Honor `Retry-After` when it is present. It says when to come back, not how
  often you may try.
- Bound every retry loop. A job that retries forever turns a short blip into a
  long outage, and it does so silently.

### Designing your retry policy

Pick the loop length from what the operation is for, not from habit. An
interactive checkout should give up in a few seconds and hand the user a clear
error; a nightly reconciliation export can afford a patient loop that spans
minutes. What both share is the shape: same idempotency key, exponential
backoff with jitter, a bounded number of attempts, and a escalation path -
alert or ticket - when the budget runs out while the work still matters.

### Rate limits

HTTP 429 means the client exceeded its request budget for the moment. The
response carries `Retry-After`; treat it as authoritative. The budget that
applies to your client is documented in
[API rate limits (v2)](../decisions/api-rate-limits-v2.md), and the response
headers let you pace yourself before you ever see a 429.

### Webhook redelivery

Webhook redelivery follows the dispatcher's schedule, not this guide's: the
[Webhook Dispatcher](../services/webhook-dispatcher.md) owns the backoff
curve, the total window, and the dead-letter behavior. If your receiver is
down for a while, per-event replay is available; see
[Handling webhook failures](./handling-webhook-failures.md).

## Example

```json
{
  "error": {
    "type": "rate_limited",
    "code": "too_many_requests",
    "message": "The client exceeded its request budget. Retry after the reset time.",
    "retryable": true
  },
  "request_id": "req_9TzPqW4nLb"
}
```

A 429 body looks exactly like this, and the `Retry-After` header rides on top
of it. Log `request_id` with your retry decisions; it is the field support
asks for first.

## Related

- [Error codes](../reference/error-codes.md) - the full table of codes with their HTTP statuses.
- [Idempotent payments](./idempotent-payments.md) - retrying writes without duplicates.
- [Handling webhook failures](./handling-webhook-failures.md) - when deliveries, not requests, fail.

## History

- 2026-02: aligned the class table with the error code taxonomy decision.
- 2025-11: first version.
