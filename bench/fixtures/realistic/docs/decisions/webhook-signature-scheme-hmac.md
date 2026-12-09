---
type: Decision
title: HMAC webhook signatures
description: "How Northwind Payments signs webhook deliveries and how receivers verify them."
tags: [webhooks, security, hmac]
status: stable
generated: { by: "northwind-docs/platform", at: "2025-12-03" }
---

# HMAC webhook signatures

## Context

Webhook receivers must be able to prove that a POST really came from Northwind
and that its body was not altered in transit. An earlier draft scheme used a
shared static token in a header, which proved possession of the secret but not
the integrity of the body, and one leaked token would have forced a
coordinated rotation across every receiver at once.

## Decision

Deliveries are signed with HMAC-SHA256. Each webhook subscription has its own
signing secret, generated at creation and shown once, prefixed `whsec_`. The
signature covers the delivery timestamp and the exact raw body, so a receiver
verifies authenticity and integrity with one comparison.

The `Northwind-Signature` header carries the timestamp and the signature:

```
Northwind-Signature: t=1776249600,v1=5f8a3c2b1d9e4a7c6f0b2d8e1a4c3b5d7f9e2a1c
```

The signed payload is the timestamp, a period, and the exact bytes of the
request body. The hex-encoded HMAC-SHA256 of that payload with the signing
secret is the `v1` value. Receivers compute it over the raw body - not over a
re-serialized JSON - and compare with a constant-time comparison.

A receiver should reject a delivery whose timestamp differs from its own clock
by more than 5 minutes, because replaying an old signed body is the cheapest
attack against a naive verifier. Tolerating a couple of minutes of clock skew
on both sides is normal; anything wider is an invitation.

### Verification snippet

```typescript
import { createHmac, timingSafeEqual } from "crypto";

export function verify(rawBody: string, header: string, secret: string): boolean {
  const parts = new Map(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = parts.get("t");
  const v1 = parts.get("v1");
  if (!t || !v1) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(v1);
  return a.length === b.length && timingSafeEqual(a, b);
}
```

### Secret rotation

A rotation creates a second secret for the subscription. The dispatcher signs
deliveries with the old secret and the new one during the rotation, and the
header lists both signatures; receivers accept either until the old secret is
withdrawn. Rotation is per subscription, so a leaked secret never forces a
coordinated change across receivers.

## Consequences

- Receivers must keep the raw body available to the verifier. Frameworks that
  parse JSON first make verification impossible, and that is the most common
  integration bug we see.
- The per-subscription secret bounds the blast radius of a leak to one
  endpoint, and the rotation procedure is small enough to run calmly.
- Signature failures look like ordinary receiver rejections to the dispatcher;
  [Handling webhook failures](../guides/handling-webhook-failures.md) covers
  how to tell them apart.
- The scheme is stable. Changing it would be a breaking change to every
  receiver and would need a versioned migration like the API's.

## Status

Accepted in December 2025 and shipped with the current subscription flow. The
scheme has not changed since; the rotation procedure was clarified once after
the first live rotation.
