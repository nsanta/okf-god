---
type: Class
title: Idempotency Key
description: "The client-supplied value that makes a retried payment request safe by tying retries to one stored response."
tags: [idempotency key, idempotency token]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-04-02" }
---

# Idempotency Key

## Definition

An idempotency key is a value a client invents and sends with a mutating request so that retries are safe. The [Payment Gateway](../services/payment-gateway.md) stores the first response it produces under that key; when the same key arrives again, the gateway returns the stored response instead of executing the mutation a second time, no matter whether the first attempt had already reached the ledger or the network failed on the way back.

The key belongs to one logical request. Reusing a key with a different request body is refused as a conflict, not replayed; the gateway treats that mismatch as a client bug. Keys are scoped per API key, so two merchants that pick the same string cannot collide.

How long the gateway keeps a stored response before the key is forgotten is the retention window documented on the Payment Gateway page. The [Idempotent payments](../guides/idempotent-payments.md) guide covers the client-side pattern: generate one key per logical request, keep it across retries, and never regenerate it mid-retry. Batch jobs that replay older work generate fresh keys rather than reuse them, because a forgotten key means the retry would execute as a new request.

## Synonyms (tags)

- `idempotency key` - the API's name, used in the `Idempotency-Key` header and the guides.
- `idempotency token` - the same value, as some SDKs and older integrations call it.

Both spellings mean the same header value.
