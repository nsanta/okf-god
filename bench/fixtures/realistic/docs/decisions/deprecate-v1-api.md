---
type: Decision
title: Deprecating the v1 API
description: "The timeline and rules for retiring the /v1 API paths in favor of /v2."
tags: [api, v1, deprecation]
status: stable
generated: { by: "northwind-docs/platform", at: "2025-12-04" }
---

# Deprecating the v1 API

## Context

The v1 API predates the current resource model: resource names, error shapes,
and pagination all differ from v2, and every fix had to be hand-ported twice.
Dual-running both versions doubled the review load on the gateway team, and
the v1 surface kept collecting integrations that v2 had already replaced. The
company cannot freeze v1 forever, and it cannot keep porting every change
twice.

## Decision

The v1 paths are frozen and then retired. The rules:

- No new functionality lands on v1; bug fixes are limited to security and
  correctness.
- New integrations start on v2; the sandbox provisions v2 by default.
- The v1 API is retired on 2026-09-30. After that date, requests to /v1
  receive HTTP 410 with an error envelope whose message names the retirement
  date and points at the v2 equivalent.
- Every v1 response carries `Deprecation` and `Sunset` headers naming the
  retirement date, so clients can detect v1 usage in their own logs instead of
  waiting for us to tell them.

### Milestones

The retirement was announced in the
[API changelog](../reference/api-changelog.md), and each step below was
announced there as it happened:

| Milestone | Date |
| --- | --- |
| Retirement announced in the API changelog | 2025-11-20 |
| v1 feature freeze; security fixes only | 2026-01-31 |
| Migration guide and sandbox defaults for v2 | 2026-02-28 |
| Reminder banners on the developer portal | from 2026-06-01 |
| v1 retired; /v1 answers HTTP 410 | 2026-09-30 |

Most integrations map one-to-one onto v2 resources, and the mechanical change
is the path and the resource name:

```bash
# Before (v1)
curl -X POST https://api.northwindpayments.example/v1/payments \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -d amount=12500 -d currency=USD

# After (v2)
curl -X POST https://api.northwindpayments.example/v2/payment_intents \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -d amount=12500 -d currency=USD
```

### What does not migrate one-to-one

Three areas need reading, not just search-and-replace:

- Resource names: a handful of v1 nouns became different v2 resources, and
  their response fields moved with them; the changelog lists each rename.
- Error handling: v1 error bodies predate the current envelope, so parsers
  written for v1 shapes must be re-tested against v2; the taxonomy is the
  reference for what v2 returns.
- Pagination: v1 pages were offset-based, v2 pages are cursor-based, and a
  translation is not always mechanical for consumers that jump to arbitrary
  pages.

## Consequences

- The gateway team stops maintaining two surfaces, which is where the review
  time was going.
- Integrations that ignore the headers will discover the retirement as a hard
  failure on the retirement date. The developer portal report shows each
  client its own v1 traffic share, so nobody is surprised.
- Old guides written against v1 stay online as retired documents that link to
  their current replacements; see the retired webhook guide
  ([Creating webhook subscriptions (v1)](../guides/webhook-subscriptions-v1.md)).
- Error handling changes with the surface. v1 responses predate the current
  error envelope, so clients should re-test their parsers against the v2
  envelope described in the
  [Error code taxonomy](./error-code-taxonomy.md).

## Status

Accepted in December 2025. The freeze took effect on schedule in January
2026, migration progress is reviewed monthly against the traffic report, and
the retirement date has not moved.
