---
type: Research
title: Webhook delivery guarantees survey
description: "A survey of the delivery guarantees the Webhook Dispatcher can honestly make, and what strengthening them would cost."
tags: [webhooks, reliability, research]
status: draft
generated: { by: "northwind-docs/platform", at: "2026-06-05" }
---

# Webhook delivery guarantees survey

Merchants ask, in support tickets and contract negotiations, what the
dispatcher guarantees. The honest answer today is "at-least-once, within a
retry window, with a dead-letter queue behind it", and the implemented
guarantees are on the [Webhook Dispatcher](../services/webhook-dispatcher.md)
page. This note surveys what stronger guarantees would cost; nothing here
changes the dispatcher.

## What is promised today

Delivery is at-least-once by construction. An event is written to the
outbox before delivery is attempted, an acknowledgment is required before
the delivery is closed, and a lost acknowledgment means the event is
attempted again. That produces the property merchants care about - a
delivered event really happened, and one that happened will be delivered
eventually unless it exhausts the retry window - and the cost to design
for: duplicates are possible, and order is not.

Deduplication is left to the receiver, on the event identifier. The
signature scheme defined in
[HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md)
means a duplicate is verifiably the same event, so deduplication is a set
lookup. The [Handling webhook failures](../guides/handling-webhook-failures.md)
guide describes the receiver-side posture; subscription mechanics are in
[Creating webhook subscriptions](../guides/webhook-subscriptions.md).

## The guarantees merchants ask for

### Ordering

The most requested strengthening is per-subscription ordering: events for
one account, or events of one type for one account, delivered in the order
they occurred. The dispatcher could order deliveries per subscription
without touching the event streams, because it knows each event's
position. The costs are threefold: a stalled delivery at the head of a
queue holds every event behind it, so a half-broken endpoint degrades from
eventually-caught-up to permanently-behind; the delivery worker pool must
be partitioned per subscription; and retries complicate ordering, because
the event behind the stalled one either waits for the retry or delivers
out of order.

A middle path exists: ordering only within an event type per account,
which matches how merchants consume the payloads. The same costs apply
with smaller blast radius; this is the option worth prototyping.

### Exactly-once

Exactly-once delivery is not buildable, and saying so in the docs is
better than pretending. The dispatcher can achieve exactly-once *effect*:
an event delivered at least once, with the receiver able to prove which
deliveries are duplicates. The dedup story already supports that; the gap
is that the receiver implements the dedup. A receiver-side aid worth
considering is a documented dedup recipe in the guides, with reference
code per language, rather than any dispatcher change.

### Delivery confirmation

Merchants ask for proof that a delivery reached them and what it
contained: a delivery log per subscription, queryable, with the response
the endpoint returned. The dispatcher keeps enough to build this today,
and the value is real - the first hour of every webhook incident is spent
reconstructing what was attempted. The cost is storage for the attempt
history, a retention policy, and an access surface so merchants read only
their own log. It is the cheapest.

## What would change operationally

Both strengthenings raise the dispatcher's state: ordering adds
per-subscription queues, confirmation adds attempt history, and both
interact with the retry and dead-letter behavior on the service page. Two
failure modes must be designed against first: a subscription whose queue
grows without bound while its endpoint is down, and the dispute that
arises when a merchant's own bug is attributed to the dispatcher. The
runbook for rotating compromised endpoints, sketched in
[Webhook endpoint rotation](../runbooks/webhook-endpoint-rotation.md),
also needs to exist before confirmation is promised: a queryable log is a
liability once an endpoint's secret leaks.

## Recommendation

In order: build the delivery log first, prototype type-per-account
ordering second, and write the dedup recipe rather than promising
exactly-once. The delivery log is the only one that reduces operational
load for the platform as well as merchants; judge the others against the
prototype's cost to the delivery worker pool.

## Related

- [Webhook Dispatcher](../services/webhook-dispatcher.md) - the implemented guarantees.
- [Dead-letter queue growth](../runbooks/webhook-dispatcher-dlq.md) - what happens when receivers fail.
- [Adopting Kafka for event delivery](../decisions/adopt-kafka-for-events.md) - the transport underneath.
