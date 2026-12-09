---
type: Class
title: Payment Intent
description: "The object that tracks one attempt to charge a customer through its lifecycle, from creation to a terminal state."
tags: [payment intent, intent]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-03-05" }
---

# Payment Intent

## Definition

A payment intent is the platform object that represents one attempt to charge a customer. The Payment Gateway creates it when a merchant requests a charge, and the intent carries the amount, the currency, the payment instrument reference and the merchant account it belongs to. Everything that happens next - authorization, capture, cancellation, failure - is a state change on that one object, so a merchant can always ask the API "what happened to this charge" and get one answer.

The intent is distinct from the money movement it produces. A successful intent causes the gateway to post entries to the [Ledger](../services/ledger.md) and, once captured, to publish an event that webhooks and internal consumers receive. The intent itself is the agreed place to reconcile against: statements, dispute records and settlement batches all reference intents, not raw HTTP calls.

Intents are immutable once terminal. A failed intent is never reopened; a new attempt means a new intent, which is what keeps retries and disputes attributable to exactly one attempt. Endpoint references for creating and reading intents are part of the public API surface, and the sandbox exposes the same lifecycle with test instruments.

## Synonyms (tags)

The frontmatter tags name the spellings other pages use for this concept:

- `payment intent` - the full name, used in guides and the API reference.
- `intent` - the short form used in dashboard copy and runbook notes.

Both spellings mean the same object; the catalog keeps them together under this entry.
