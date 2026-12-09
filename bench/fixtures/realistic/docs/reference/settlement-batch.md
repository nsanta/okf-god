---
type: Class
title: Settlement Batch
description: "The record the Settlement Worker assembles and advances through its lifecycle from open to closed."
tags: [settlement batch, batch]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-04-22" }
---

# Settlement Batch

## Definition

A settlement batch is the record that groups captured payments for submission to the bank. The [Settlement Worker](../services/settlement-worker.md) assembles a batch from the payments captured since the previous cutoff, converts amounts that need conversion, and posts the settlement entries to the ledger. The batch, not the individual payment, is what the bank sees: reconciliation statements arrive against batches, so merchants trace a day's volume through the batch it settled in.

A batch advances through a small, explicit lifecycle: it is opened with the payments it contains, submitted to the bank, and closed when the bank confirms. The states and the fields of the record are the contract between the worker, the scheduler that decides when cutoffs fall, and the operators who unstick a batch that stops moving; the stuck-batch runbook is written against these states.

The batch record lives on the ledger. It is an ordinary ledger object, so it is journaled like everything else: opening, submitting and closing a batch are movements with entries, and the batch's own state changes ride the same event stream as payments and payouts. Merchant-facing settlement notices are produced from those state changes, not from a separate store.

## Synonyms (tags)

- `settlement batch` - the full name, used across services and runbooks.
- `batch` - the short form used in dashboards, alert names and operator conversation.

Both spellings mean the same record; the short form is never used in API field names.
