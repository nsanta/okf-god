---
type: Decision
title: Error code taxonomy
description: "The single error envelope and the rules for assigning classes, codes, and retryability across the API."
tags: [api, errors, standards]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-05-27" }
---

# Error code taxonomy

## Context

Before the taxonomy, each service shaped its errors differently: some returned
a bare message string, some a nested object, and none agreed on when an error
meant "try again". Client teams wrote per-endpoint parsers, and the sandbox
could not teach the real behavior because the shapes diverged between
services. The cost showed up as support tickets whose first question was
always "what did the response actually look like".

The second cost was quieter: because nothing constrained the vocabulary, the
same condition wore three different codes in three services, and a client
that learned one spelling broke when it called the next endpoint. A taxonomy
is less about the fields and more about agreeing that a condition has one
name, one class, and one retryable answer, everywhere, forever.

## Decision

Every error response uses one envelope. A single `error` object carries the
class, the stable code, a human message, and a retryable flag; a top-level
`request_id` ties the response to the gateway logs.

| Field | Where | Meaning |
| --- | --- | --- |
| type | error.type | The coarse class; drives client behavior |
| code | error.code | The stable machine-readable string; never renamed |
| message | error.message | Human-readable; safe to show to operators |
| retryable | error.retryable | Whether the same request may succeed later |
| request_id | top level | Correlates the response with Northwind logs |

### Classes and HTTP mapping

Classes map onto HTTP statuses so that clients which only read status codes
still behave sanely:

| Class | HTTP status | Retryable by default |
| --- | --- | --- |
| request | 400 | no |
| authentication | 401 | no |
| permission | 403 | no |
| not_found | 404 | no |
| conflict | 409 | no |
| rate_limited | 429 | yes |
| processing | 500, 502, 503 | yes |

Codes are added through a small review: a code needs a class, a stable
spelling, and a retryable answer. Codes are never renamed and never reused
with a different meaning; a retired code keeps its meaning forever. The full,
current list of codes lives in the
[Error codes](../reference/error-codes.md) reference, and the client-side
guidance for retrying is in
[Errors and retries](../guides/errors-and-retries.md).

### Retiring a code

A code is retired by marking it in the reference and returning a replacement
from the same class. Old clients keep parsing the retired spelling, because a
code's meaning is frozen once published. Two spellings may point at the same
condition only during a deprecation window, and the reference marks which one
is current so that new integrations do not pick the retired one by accident.

An example response:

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

## Consequences

- One parser serves every endpoint; client libraries share a single error
  hierarchy keyed on `type`.
- The `retryable` flag is advisory, not a license to hammer the API; backoff
  rules live in the retry guide, not in the flag.
- Adding a class is a breaking change and requires a new decision; adding a
  code inside an existing class is routine and ships with the service.
- The taxonomy is enforced by a shared response helper in each service, so a
  service cannot accidentally ship a hand-rolled error shape.
- The sandbox returns the same envelope with the same codes, so integration
  tests exercise real failure handling.

## Status

Accepted in May 2026 for all v2 endpoints. v1 responses predate the envelope
and are not retrofitted; they retire with the v1 surface
([Deprecating the v1 API](./deprecate-v1-api.md)).
