---
type: Class
title: Chargeback
description: "The record of a cardholder's dispute that pulls a settled payment back through investigation and possible reversal."
tags: [chargeback, dispute]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-05-06" }
---

# Chargeback

## Definition

A chargeback is the record of a cardholder disputing a payment through their issuer. The issuer pulls the funds back provisionally, the dispute arrives at Northwind Payments with its reason code, and the chargeback becomes an object with its own lifecycle: opened, evidence due, resolved as won or lost. It references the [Payment Intent](./payment-intent.md) it disputes, never the raw HTTP call, which is what ties the dispute to exactly one attempt.

The lifecycle is driven by card network deadlines. Evidence must be submitted before the issuer's window closes; missing the window forfeits the dispute regardless of its merits. When a dispute is lost, the gateway reverses the payment's money movement on the [Ledger](../services/ledger.md) as a new balancing entry that references the original, and the merchant sees the dispute's state change as a dispute event from the [Webhook Dispatcher](../services/webhook-dispatcher.md), not as a revision of an old payload.

Chargebacks are distinct from refunds: a refund is initiated by the merchant, a chargeback is initiated by the cardholder over the merchant's head. The two can coexist on the same payment, and the platform tracks both without merging them.

## Synonyms (tags)

- `chargeback` - the platform's name, used in the API and the dashboards.
- `dispute` - the broader term used in operator speech and internal queues, covering chargebacks and their inquiries.

Both spellings refer to the same object; reports tend to say disputes, the API says chargebacks.
