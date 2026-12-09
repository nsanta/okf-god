---
type: Guide
title: Creating webhook subscriptions
description: "How to register an HTTPS endpoint with Northwind Payments and subscribe it to webhook events."
tags: [webhooks, api, integration]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-05-11" }
---

# Creating webhook subscriptions

A webhook subscription tells the [Webhook Dispatcher](../services/webhook-dispatcher.md)
to POST events for your account to an HTTPS endpoint you run. This guide
covers choosing events, registering the endpoint, storing the signing secret,
and the delivery contract your endpoint has to meet.

## Before you start

- An HTTPS endpoint on a public domain. Plain HTTP and self-signed certificates are rejected at registration.
- The list of event types you actually need; every extra event is traffic your endpoint must acknowledge.
- A place to store the signing secret, such as your secret manager.

## Steps

### Pick your events

Subscribe to the narrowest set that covers the integration. The dispatcher
redelivers anything your endpoint fails to acknowledge, so an over-broad
subscription turns every receiver hiccup into retry traffic.

| Event | Fired when |
| --- | --- |
| payment.succeeded | A payment intent reaches its succeeded state |
| payment.failed | A payment intent ends in a final failure |
| payout.created | A payout was accepted and queued |
| payout.paid | Funds arrived at the destination account |
| payout.failed | A payout ended in a final failure |
| settlement.batch_closed | A settlement batch completed its run through the bank |

Add events later through the same resource rather than recreating the
subscription; the signing secret and the event id namespace survive an
event-list change. Treat the initial list as a minimum: it is cheaper to add
an event when a feature ships than to discover a missing delivery after the
fact.

### Register the endpoint

Create the subscription with the endpoint URL and the event list:

```bash
curl -X POST https://api.northwindpayments.example/v2/webhook_subscriptions \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -d url=https://payments.example.com/hooks/northwind \
  -d "events[]=payment.succeeded" \
  -d "events[]=payout.paid"
```

The response contains the subscription and its signing secret:

```json
{
  "id": "whs_7RtMqB2vXn",
  "url": "https://payments.example.com/hooks/northwind",
  "events": ["payment.succeeded", "payout.paid"],
  "secret": "whsec_9f3Kq2Lm8VxZ",
  "status": "active"
}
```

### Store the signing secret

The secret is shown once, at creation. Store it in your secret manager; it is
what your endpoint uses to verify the `Northwind-Signature` header on every
delivery. The scheme, the header format, and a ready-made verification snippet
are specified in
[HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md).

### Verify before trusting

Reject any delivery whose signature does not verify, and reject deliveries
whose signed timestamp is stale. A valid signature proves that the delivery
came from Northwind and that nobody altered the body in transit; both checks
are one comparison when the scheme is implemented as the decision describes.

### Manage the subscription over time

A subscription is a long-lived object, and most integrations touch it more
than once. Update the event list through the same resource instead of
creating a parallel subscription; two subscriptions on one endpoint are the
most common source of double-processing. When you rotate the endpoint URL,
the signing secret changes with it, so ship the verifier update and the URL
change in one deploy. A subscription that keeps failing is disabled
automatically, and re-creating it is the supported way back; do not try to
resurrect a disabled subscription by editing it.

### Common registration errors

| Problem | What happens | Fix |
| --- | --- | --- |
| url is plain HTTP | Rejected at registration | Serve the endpoint over HTTPS with a public certificate |
| events list is empty | Rejected at registration | Name at least one event type |
| self-signed or expired TLS | Rejected at registration | Use a certificate a public authority signed |
| second subscription for the same URL | Allowed, but both deliver | Delete the one you did not intend; filter on event id meanwhile |

## The delivery contract

Your endpoint accepts POSTs with a JSON body and answers with any 2xx status.
Endpoint URLs must respond within 5 seconds or the delivery counts as failed.
Do the slow work after answering: enqueue the event locally, return quickly,
and process out of band. Failed deliveries are retried on the dispatcher's
schedule; the operational side of failures, including replays, is covered in
[Handling webhook failures](./handling-webhook-failures.md).

If your handler cannot meet the response budget today, measure it under
production load before registering the endpoint, not after the first paged
incident.

### What a failed delivery costs you

A failed attempt is not lost. The dispatcher retries it within its own
window, and an event that never succeeds is dead-lettered per subscription
rather than dropped silently. Both behaviors belong to the dispatcher; the
failure guide is the drill for anything that happens after the first failure,
and this guide stops at the contract.

## Limits and retention

- Changing the endpoint URL issues a new signing secret; deploy the verifier change and the URL change together.
- A subscription that keeps failing is disabled automatically and the contact on record is emailed; re-create it to start over.
- The dispatcher stores events and their attempt history for its own retention period, documented on the dispatcher page.

## History

- 2026-05: rewritten for the /v2 endpoints and the current delivery contract.
  The previous version of this guide remains available as
  [Creating webhook subscriptions (v1)](./webhook-subscriptions-v1.md).
