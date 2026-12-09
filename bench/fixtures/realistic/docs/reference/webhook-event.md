---
type: Class
title: Webhook Event
description: "The record of one platform occurrence that the Webhook Dispatcher signs and delivers to merchant endpoints."
tags: [webhook event, event]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-04-08" }
---

# Webhook Event

## Definition

A webhook event is the record of one thing that happened on the platform, shaped for delivery to merchant endpoints. The [Webhook Dispatcher](../services/webhook-dispatcher.md) builds it from the platform's event streams, signs it with the shared HMAC scheme, and posts it to each endpoint subscribed to its type. An event carries an identifier, a type such as `payment.succeeded` or `payout.paid`, a creation timestamp and a JSON payload fixed by the event type.

An event is a delivery unit, not a domain object. The same occurrence can be delivered more than once when an endpoint's acknowledgment is lost on the wire, so receivers deduplicate on the event identifier rather than on the payload. Ordering between two events is not promised either; a receiver that cares about sequence reconciles against the API rather than trusting arrival order.

What an endpoint receives is exactly the event as it was signed. The dispatcher never rewrites a payload between subscription and delivery, which is what makes signature verification meaningful. Failed deliveries follow the dispatcher's delivery policy; the [Handling webhook failures](../guides/handling-webhook-failures.md) guide covers diagnosis and replay, and the [Webhook signature scheme](../decisions/webhook-signature-scheme-hmac.md) decision defines the signing format.

## Synonyms (tags)

- `webhook event` - the full name used across the API and the guides.
- `event` - the short form used in payload type names and alert labels.

Both spellings mean the same record; the payload always names the field `event`.
