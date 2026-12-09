---
type: Guide
title: Creating webhook subscriptions (v1)
description: "The retired guide to registering webhook subscriptions on the v1 endpoints; kept for existing integrations."
tags: [webhooks, api, v1]
status: deprecated
superseded_by: ./webhook-subscriptions.md
generated: { by: "northwind-docs/devex", at: "2025-11-06" }
---

# Creating webhook subscriptions (v1)

This guide is retired; the current guide is [Creating webhook subscriptions](./webhook-subscriptions.md).

It stays online because some integrations still register endpoints through the
v1 paths, which are scheduled for retirement; the timeline is owned by
[Deprecating the v1 API](../decisions/deprecate-v1-api.md).

## How v1 worked

On v1, a subscription was created against `/v1/webhook_subscriptions` with the
endpoint URL and a single comma-separated `events` parameter:

```bash
curl -X POST https://api.northwindpayments.example/v1/webhook_subscriptions \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -d url=https://payments.example.com/hooks/northwind \
  -d "events=payment.succeeded,payout.paid"
```

The response carried the subscription id and the signing secret, exactly as
the current flow does. The dispatcher delivered to the endpoint with the same
HMAC scheme that is in use now; only the envelope around the flow changed.

The delivery contract was looser than the current one:

Endpoint URLs must respond within 10 seconds or the delivery counts as failed.

Integrations tuned to that budget should measure their handler time again
before moving to v2, because the current contract is tighter. Everything else
about verification is unchanged: the header name, the signed payload, and the
secret prefix are all specified in
[HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md).

Delivery history behaved the same way on v1: failed attempts were retried
automatically and dead-lettered when they ran out of chances, and the
operational drill was the one described in the current failure guide.

## v1 versus the current guide

| Aspect | v1 guide | Current guide |
| --- | --- | --- |
| Endpoint | `/v1/webhook_subscriptions` | `/v2/webhook_subscriptions` |
| Event parameter | one comma-separated `events` string | repeated `events[]` fields |
| Signing secret | returned once at creation | unchanged |
| Response timeout | the budget stated above | the budget stated in the current guide |
| Status | retired, kept for existing integrations | active |

## Migrating

1. Register the same endpoint URL through the current guide's flow, using the repeated `events[]` parameter style.
2. Store the new signing secret. While both subscriptions are live you will receive duplicate deliveries; filter on the event id, which is stable across both.
3. Delete the v1 subscription once v2 deliveries are confirmed arriving, and fold the two verifiers back into one.

Most migrations are mechanical. The two cases that need thought are
integrations that parsed the comma-separated `events` string on their side
during setup, and integrations that pin the endpoint path in configuration
templates; both should switch in the same deploy as the verifier cleanup.

## History

- 2026-05: retired when the current guide replaced it; see the banner above.
- 2025-11: original version, written against the v1 endpoints.
