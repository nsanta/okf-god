---
type: Service
title: Identity Service
description: "Issues and verifies the API keys, client credentials and service tokens every caller presents to the platform."
tags: [identity, auth, tokens]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-05-06" }
---

# Identity Service

## Overview

Identity issues and verifies the credentials every caller presents to the platform. Merchants integrate with API keys; server-to-server integrations use OAuth2 client credentials; internal services authenticate to each other with service tokens. Identity is the only issuer of access tokens on the platform, but verification is deliberately decentralized: every service validates tokens locally against cached signing keys, so an Identity outage slows issuance without taking the API down.

The service is written in TypeScript, runs in us-east-1, and is owned by Platform. Its console surface - key creation, secret rotation, audit views - ships with the merchant dashboard, and its audit log is the record auditors read for credential lifecycle questions.

## Architecture

- **Token issuance.** The token endpoint implements the client credentials grant. Identity issues JWT bearer tokens with a one-hour TTL. Steady callers request a new token when the old one nears expiry; there are no refresh tokens in the machine flow, because an hourly re-issue is cheaper and safer than long-lived grants. Tokens carry the account, the granted scopes and the audience, and are signed with asymmetric keys.
- **Signing keys.** Keys rotate on a published schedule; the previous key stays available for verification until every live token signed with it has expired, so rotation never invalidates a token early. Verifiers fetch the public keys from the JWKS endpoint and cache them locally, and the JWKS endpoint always serves the current and previous key together.
- **API keys.** Keys are created in the dashboard, shown once, and stored hashed. Sandbox keys are prefixed `sk_test_`, production keys `sk_live_`. Validation happens where the key is presented: the gateway checks presented keys against the key directory Identity maintains, so key revocation propagates at the gateway's cache cadence rather than through a live lookup on every request.
- **Storage.** Issuance state lives in a Postgres cluster in us-east-1 with a synchronous standby in a second availability zone. Verification stays available through a failover because it is stateless; only issuance pauses briefly while the standby takes over.

A decoded access token, with the claims every verifier relies on:

```json
{
  "iss": "https://identity.northwindpayments.example",
  "sub": "acct_7f2d91",
  "aud": "api.northwindpayments.example",
  "scope": "charges:read payouts:write",
  "iat": 1780272000,
  "exp": 1780275600
}
```

## Credential types

| Credential | Issued by | Lifetime | Notes |
| --- | --- | --- | --- |
| API key (`sk_test_`, `sk_live_`) | Dashboard, stored by Identity | No fixed expiry; rotated by the merchant | Hashed at rest; validated by the gateway |
| Access token (JWT bearer) | Token endpoint | One hour | Client credentials grant; carries scopes and audience |
| Service token | Internal issuer | One hour | Machine-to-machine calls between platform services |
| Dashboard session | Console flow | Browser session | Not part of the public API |

Scopes are granted per client credential and reviewed when an integration ships. A credential that asks for scopes it has never used is flagged in the quarterly credential review, and unused credentials are retired rather than left to linger.

## Dependencies

- [Config Service](../services/config-service.md "{type: depends_on}") - issuer settings, the scope catalog and the key-rotation schedule parameters are read from configuration; the last-known scope catalog keeps issuance working when configuration is briefly unreachable.

Everything else Identity needs it holds itself. There is no dependency on the gateway or on the services that consume tokens; the dependency direction always points the other way.

## SLOs and capacity

| Indicator | Target | Notes |
| --- | --- | --- |
| Token issuance p99 | 150 ms | Includes signing |
| Key directory lookup p99 | 20 ms | Served from cache at the gateway |
| JWKS availability, 30 days | 99.99% | Verification depends on it |
| Issuance throughput at peak | 300 tokens/s | Settlement-day peak |

Issuance load is spiky and bursty rather than steady, because callers request tokens in bursts at the start of batch windows. The deployment is sized for the settlement-day peak with headroom, and issuance is the only path that touches the database, so capacity planning focuses there and treats verification as free at the edge.

## Failure modes

| Failure | Behaviour | On-call action |
| --- | --- | --- |
| Signing key rotation stalls | New tokens keep the old key; nothing breaks yet | Inspect the rotation job; the previous key stays published, so there is time |
| Database failover | Issuance pauses briefly; verification is unaffected | Follow the failover alerts; issuance resumes automatically |
| Client clock skew | Tokens are rejected at the verifier | The skew allowance is intentionally small; fix the client clock |
| Scope catalog drift | Tokens with unknown scopes are rejected | Redeploy the scope catalog from configuration |

The failure mode that matters most is issuance unavailability, because it stops new integrations and burst windows; it has its own runbook, linked below. Verification is designed to keep working through every failure on this table, which is why the table's on-call actions are about issuance, not about tokens already in the field.

## Runbooks

[Identity token issuance failures](../runbooks/identity-token-outage.md) covers issuance outages: the symptoms callers see, what keeps working while issuance is down, and the recovery steps in order.

## Ownership

- **Team**: Platform. The service follows the Platform weekly on-call rotation.
- **Escalation**: PagerDuty service `platform-identity`; incidents are classified with the [severity definitions](../decisions/severity-levels.md).
- **Dashboards**: Grafana `identity / issuance`; alerts `IdentityIssuanceErrors` and `IdentityKeyRotationStalled` fire to PagerDuty.
- **Code**: `platform/identity` in the monorepo; console changes ship with the merchant dashboard.
