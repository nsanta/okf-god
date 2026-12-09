---
type: Guide
title: Integrating payouts
description: "How to send payouts to bank accounts through the Payout Orchestrator and track them to completion."
tags: [payouts, api, integration]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-03-03" }
---

# Integrating payouts

A payout moves funds from a Northwind balance to a bank account. Two services
do the work: the [Payout Orchestrator](../services/payout-orchestrator.md "{type: explains}")
accepts the transfer, reserves the funds, and schedules it, and the
[Settlement Worker](../services/settlement-worker.md "{type: explains}") moves
the batch through the bank rails. This guide walks through creating a payout,
tracking it to completion, and handling the failure cases your integration
should expect.

## Before you start

- A bearer token with the `payouts:write` scope.
- A verified destination bank account for the merchant; payouts to unverified accounts are rejected at creation.
- Enough available balance on the source account; the orchestrator reserves the amount when the payout is created.
- A webhook subscription covering the payout events, if you want updates pushed instead of polled.

## How payouts flow

1. Your integration creates the payout. The orchestrator validates the destination, reserves the amount, and queues the transfer.
2. A cross-currency payout converts at the rate the [FX Rate Service](../services/fx-rate-service.md) published at creation. The applied rate is stored on the payout, so later rate movements never change an existing transfer.
3. The orchestrator groups queued transfers into batches and hands each batch to the settlement flow, which submits it to the bank and tracks it through the rails.
4. Webhooks report the outcome. Subscribe to the payout events as shown in [Creating webhook subscriptions](./webhook-subscriptions.md).

### Payout statuses

| Status | Meaning | Terminal | Webhook |
| --- | --- | --- | --- |
| created | Accepted and queued; funds reserved | no | payout.created |
| processing | Submitted to the bank rails; awaiting confirmation | no | none |
| paid | Funds arrived at the destination account | yes | payout.paid |
| failed | The bank rejected or returned the transfer | no, while the orchestrator may retry | payout.failed |
| canceled | Canceled by your integration before submission | yes | payout.canceled |

The `failed` row needs care: the orchestrator retries a failed transfer on its
own schedule (see the Payout Orchestrator page) before it gives up, so treat
`payout.failed` as "not succeeded yet" rather than as a reason to resubmit the
transfer yourself. A resubmission creates a second transfer, and the first one
may still land; unwinding that pair is a support ticket, not a code path.

## Steps

### Create the payout

```bash
curl -X POST https://api.northwindpayments.example/v2/payouts \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -d merchant_account=ma_nwpr_2Xk9 \
  -d destination=ba_nwpr_7Qw2Er \
  -d amount=250000 \
  -d currency=EUR
```

A successful creation returns the payout with its initial status:

```json
{
  "id": "po_8NvCxK5rTz",
  "object": "payout",
  "merchant_account": "ma_nwpr_2Xk9",
  "destination": "ba_nwpr_7Qw2Er",
  "amount": 250000,
  "currency": "EUR",
  "status": "created",
  "statement_descriptor": "NORTHWIND PAYOUT"
}
```

### Track the payout

Polling works, but webhooks are cheaper and more punctual: subscribe to
payout.created, payout.paid, and payout.failed, and update your records as the
events arrive. Every webhook body carries the payout id, so apply the updates
idempotently and tolerate out-of-order arrivals; a payout can move from
processing to paid while an older status notification is still in flight.

### Handle failures

Distinguish the three failure families; they have different remedies.

- Destination problems: a closed account or an unverified beneficiary. Do not retry. Fix the destination, then create a new payout.
- Balance problems: the reserve could not be taken because the balance moved between check and submission. Do not retry automatically; alert the merchant and let them decide.
- Bank problems: the rails rejected the batch for a transient reason. The orchestrator retries on its own schedule; watch for payout.paid arriving later instead of resubmitting.

### Statement descriptors and references

The `statement_descriptor` you send is what the beneficiary sees on their bank
statement, within the length the bank accepts. Merchants in regulated markets
often mandate a reference number in the descriptor; keep it short, stable, and
derived from your own order id so that reconciliation on both sides matches.

## Testing payouts

Build the whole flow in the sandbox first; see [Using the sandbox](./using-the-sandbox.md)
for keys and for how to force failure outcomes with test destinations. A
sandbox payout walks the same status machine as a live one, so your webhook
handling and your terminal-state logic can be exercised end to end without
touching real balances.

## Limits and retention

- Cut-off: transfers accepted before the daily cut-off are batched the same business day; later transfers wait for the next batch window.
- FX: the applied rate is fixed at creation and stored on the payout; quote displays should read the stored rate, not the live one.
- Records: completed payouts and their batches stay queryable through the API and the warehouse; the archival schedule is a data question rather than an API question, so confirm it with your Northwind contact instead of assuming it.

## History

- 2026-03: added the status table, the failure families, and the testing section.
- 2025-12: first version, before batch tracking was exposed through the API.
