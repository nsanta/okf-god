---
type: Class
title: Payout
description: "The instruction that moves funds from the platform to a merchant bank account, executed by the Payout Orchestrator."
tags: [payout, transfer, disbursement]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-03-18" }
---

# Payout

## Definition

A payout is the instruction that moves money from platform accounts to a merchant's bank account. The instruction carries an amount, a currency, a destination bank account and a rail; the [Payout Orchestrator](../services/payout-orchestrator.md) gates it through risk, locks an exchange rate when it crosses currencies, executes the bank transfer, and journals every state change as ledger entries.

A payout has one lifecycle with explicit states: it is created, approved or held, submitted to the rail, and paid or failed. The states exist because the rail is asynchronous and occasionally misleading: a transfer can be accepted and confirmed much later, or rejected after it looked accepted. The payout's state records what the rail said, never what it is assumed to have done, which is why a payout can legitimately sit in processing without anyone intervening.

Merchants see payouts as the counterpart of charges: settlement pushes money between platform accounts, and the payout moves it out to the bank. Integration is covered in the payouts guide; the stuck-transfer runbook covers the operational side of transfers that linger.

## Synonyms (tags)

- `payout` - the platform's name, used everywhere in the API and docs.
- `transfer` - what the rail call itself is; operators sometimes use it for the payout in motion.
- `disbursement` - the accounting term for the same movement, used in merchant statements.

All three name the same instruction; the API speaks only of payouts.
