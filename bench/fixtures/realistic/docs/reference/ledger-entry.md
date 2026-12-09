---
type: Class
title: Ledger Entry
description: "The immutable double-entry record of one money movement, published as an event for every consumer of the ledger."
tags: [ledger entry, posting]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-04-21" }
---

# Ledger Entry

## Definition

A ledger entry is one half of an immutable, balanced pair recorded by the [Ledger](../services/ledger.md): every money movement on the platform produces exactly one debit entry and one credit entry of equal amount. An entry names its accounts, its amount and currency, the movement it belongs to, and the batch or request that caused it. Entries are append-only; a correction is a new balancing pair that references the mistake, never an edit of an existing row.

Entries are also the ledger's output. Each posted pair is published on the `ledger.events` stream, so consumers - settlement, the data pipeline, fraud features - react to movements without querying the ledger's database. Within a single account, entries are totally ordered by posting time; across accounts no ordering is promised.

A balance is the sum of an account's entries. Because entries never change, a balance is reproducible from the entry stream alone, which is what makes reconciliation checks meaningful: any copy derived outside the ledger must agree with the sum of the stream, or there is drift to investigate.

## Synonyms (tags)

- `ledger entry` - the full name used on the ledger page and in runbooks.
- `posting` - the act of writing one balanced pair, and by extension the pair itself.

Both spellings refer to the same record; operators say "posted" for the moment the pair became visible on the stream.
