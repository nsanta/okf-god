---
type: Guide
title: Paginating list endpoints
description: "How to walk large result sets from the Northwind Payments API with cursor pagination."
tags: [api, pagination]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-06-02" }
---

# Paginating list endpoints

List endpoints return one page at a time and tell you how to fetch the next
one. Pagination is cursor-based: each page carries an opaque `next_cursor`,
and passing it back continues the listing exactly where it stopped, even if
rows were added or removed in the meantime.

## Before you start

- A bearer token with read scope for the resource you are listing.
- A consumer that can persist a cursor between runs, so a walk resumes instead of restarting.

## How it works

Every list response contains `data` and, when more rows exist, `next_cursor`
and `has_more`. Pass `next_cursor` as the `cursor` query parameter on the next
request. When `has_more` is false, you have reached the end. The cursor is
opaque: do not parse it, store a derived copy of it, or build one yourself -
always take it from the previous response.

| Parameter | Required | Meaning |
| --- | --- | --- |
| cursor | no | The `next_cursor` from the previous page; omit for the first page |
| limit | no | Page size hint; the API may return fewer rows than requested |
| created_after | no | Stable filter; safe to combine with a cursor walk |

## Example

```bash
curl "https://api.northwindpayments.example/v2/payment_intents?limit=25" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

Follow with the cursor from the response:

```json
{
  "data": [
    { "id": "pi_5QnWvT8sLd", "object": "payment_intent" }
  ],
  "next_cursor": "pi_5QnWvT8sLd",
  "has_more": true
}
```

The next request repeats the call with `&cursor=pi_5QnWvT8sLd` appended, and
keeps going until `has_more` is false.

## Pitfalls

- Do not page with offset arithmetic. There is no offset parameter, and row positions shift as data changes, so an offset walk both misses and duplicates rows.
- Do not assume a page is a consistent snapshot. If your consumer needs a stable set, stop the walk and re-query rather than treating the pages as one moment in time.
- Persist cursors between process restarts instead of restarting from the first page; the cursor resumes safely after crashes and deploys.
- A long walk can outlive one bearer token. Refresh credentials between pages rather than carrying a stale token across an hour of listing; the error handling for that case is in [Errors and retries](./errors-and-retries.md).

## Related

- [Errors and retries](./errors-and-retries.md) - backoff applies to list calls too.
- [Error codes](../reference/error-codes.md) - what a failed page means.

## History

- 2026-06: documented cursor persistence and the stable-filter guidance.
