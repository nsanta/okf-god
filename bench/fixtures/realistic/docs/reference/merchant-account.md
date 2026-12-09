---
type: Class
title: Merchant Account
description: "The account that scopes a merchant's identity, keys, balances and payment objects on the platform."
tags: [merchant account, account]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-04-30" }
---

# Merchant Account

## Definition

A merchant account is the container that scopes everything one customer of Northwind Payments owns on the platform: its API keys, its webhook endpoints, its payment intents, its payouts and its balances. Every request the [Payment Gateway](../services/payment-gateway.md) accepts resolves to exactly one merchant account through the credentials presented, and every object the platform stores carries that account as its owner. Two merchants can never see each other's objects, and a sandbox account is a distinct account rather than a flag on a live one.

The account is also the accounting boundary. Balances reported to a merchant are the sum of ledger entries under that account, payouts move funds from platform accounts to the merchant's bank on the account's behalf, and statements are cut per account. Keys are issued per account with `sk_test_` or `sk_live_` prefixes, and the account - not the key - is the unit that rate limits, subscriptions and dispute records attach to.

A merchant may hold several accounts, for example one per product line or per legal entity. Objects do not move between accounts; work that spans accounts is done through separate requests on each.

## Synonyms (tags)

- `merchant account` - the platform's name, used across the API and the guides.
- `account` - the short form used in dashboards, key prefixes and support notes.

Both spellings mean the same container; the API spells out `merchant_account` where a field names it.
