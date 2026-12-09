---
type: Reference
title: Error codes
description: "The full table of error codes the Northwind Payments API returns, with their HTTP statuses, meanings and retryability."
tags: [api, errors, reference]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-05-28" }
---

# Error codes

Every error response the API returns uses one envelope: a single `error` object
carrying the class `type`, the stable machine `code`, a human `message` and a
`retryable` flag, with a top-level `request_id` for correlation. The envelope
and the class mapping are normative in the
[Error code taxonomy](../decisions/error-code-taxonomy.md) decision; this page
is the full, current list of codes. Client-side retry discipline lives in
[Errors and retries](../guides/errors-and-retries.md).

## The code table

| Code | HTTP | Class | Meaning | Retryable |
| --- | --- | --- | --- | --- |
| invalid_parameter | 400 | request | A field failed validation; the message names the field and the expected shape | no |
| missing_field | 400 | request | A required field is absent from the body | no |
| unauthenticated | 401 | authentication | No credentials were presented with the request | no |
| invalid_token | 401 | authentication | The credential is malformed, expired, or a sandbox key aimed at production | no |
| missing_scope | 403 | permission | The credential is valid but lacks the scope the endpoint requires | no |
| resource_missing | 404 | not_found | The identifier does not exist, or exists under another account | no |
| idempotency_conflict | 409 | conflict | An idempotency key was reused with a different request body | no |
| state_conflict | 409 | conflict | A concurrent write, or a request against an object already in a terminal state | no |
| too_many_requests | 429 | rate_limited | The client exceeded its request budget; honor `Retry-After` | yes, later |
| internal_error | 500 | processing | An unexpected fault on the Northwind side | yes |
| upstream_unavailable | 502 | processing | A call to an upstream party, such as an issuer or a rail, failed | yes |
| service_unavailable | 503 | processing | The service is overloaded or in maintenance; back off and retry | yes |

A code is never renamed and never reused with a different meaning; the
[Error code taxonomy](../decisions/error-code-taxonomy.md) decision governs how
codes are added and retired. New integrations should parse `type` for behavior
and treat `code` as a stable string for logging and support.

## Codes worth a second look

`idempotency_conflict` means the retry pattern is being violated, not that the
payment failed. The fix is to generate a fresh key and send the request once;
see [Idempotent payments](../guides/idempotent-payments.md). `state_conflict`
usually means two workers raced on the same object; re-read the object and
re-run only the step that still applies.

`too_many_requests` is the one 4xx that is retryable. The response carries
`Retry-After`, which is authoritative, and the budget that applies to a client
is documented in [API rate limits (v2)](../decisions/api-rate-limits-v2.md).
The response headers let a well-behaved client pace itself before a 429 ever
arrives.

The processing class covers faults on our side of the connection. Retrying
with exponential backoff and jitter is correct; retrying money-moving POSTs is
only safe with the same idempotency key, because the first attempt may have
succeeded behind the 5xx.

## What is not an error

A declined card is not an error. Authorization endpoints return a successful
response whose outcome is declined, with reason codes attached, because the
issuer answered the question. Error codes describe requests the platform could
not process, not payments the issuer chose not to approve. Client code that
treats declines as 5xx-class failures will retry payments that were never
interrupted.

A webhook that failed to deliver is also not an API error; deliveries follow
the [Webhook Dispatcher](../services/webhook-dispatcher.md) and its own
schedule, and receiver-side recovery is covered in
[Handling webhook failures](../guides/handling-webhook-failures.md).

## Examples

A validation failure:

```json
{
  "error": {
    "type": "request",
    "code": "invalid_parameter",
    "message": "amount must be a positive integer in the smallest currency unit.",
    "retryable": false
  },
  "request_id": "req_4LtQ8wP2nR"
}
```

A throttled client:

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

The same request can be replayed after the reset time; a different request
under the same key would return `idempotency_conflict` instead. The sandbox
returns these bodies unchanged, so integration tests exercise real handling;
see [Using the sandbox](../guides/using-the-sandbox.md).

## Related

- [Error code taxonomy](../decisions/error-code-taxonomy.md) - the envelope and the rules for classes.
- [Errors and retries](../guides/errors-and-retries.md) - how to back off and when to stop.
- [Paginating list endpoints](../guides/paginating-list-endpoints.md) - the cursor errors this table does not cover.
