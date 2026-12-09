---
type: Runbook
title: Identity token issuance failures
description: "Restores OAuth2 token issuance when the Identity Service stops issuing tokens."
tags: [identity, auth, on-call]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-03-30" }
---

# Identity token issuance failures

Runbook for the Identity Service. [Identity Service](../services/identity.md "{type: runbook_for}") issues the OAuth2 client-credential tokens every other service uses for service-to-service calls. This runbook covers a spike in token issuance failures.

## Symptoms

Clients see `401` with `token_issuance_failed`, or timeouts on the token endpoint. Several dashboards light up at once - the gateway, the dispatcher and scoring all authenticate through identity, so an identity incident presents as five smaller incidents. The identity service's own error-rate panel is the fastest way to confirm the blast radius starts here.

## Impact

Services keep working on cached credentials until those expire, and issued tokens live for one hour, so the blast radius grows for up to an hour after issuance stops and heals the same way after it recovers. Merchant-facing calls fail with 401s that look like bad credentials; support must not tell merchants to rotate API keys, which is the wrong fix and makes recovery slower to read.

### Failure signatures

| Log signature | Likely cause | First action |
| --- | --- | --- |
| `key_load_failed` | Signing key unavailable after a rotation | Roll the rotation back |
| `pool_exhausted` | Database connection pool saturated | Check pool metrics before recycling |
| `cache_unreachable` | Config cache partition | Config service notes, then resume |
| `clock_skew_detected` | Host clock drift on the pods | Check time sync on the nodes |

## Diagnosis

```bash
# Issuance stats by client and outcome
nwp identity tokens stats --window 15m

# Identity pod health and the errors behind the spike
kubectl -n platform logs deploy/identity --since=15m | grep -E 'error|warn' | head -30

# Deep health: database reachability, cache reachability, key store
kubectl -n platform exec deploy/identity -- /app/healthcheck --deep

# Issuance and denial counts by client from the identity database
kubectl -n platform exec deploy/pg-identity -- psql -d identity -c "
SELECT client_id,
       count(*) AS issued,
       count(*) FILTER (WHERE outcome = 'denied') AS denied
FROM token_issuances
WHERE issued_at > now() - interval '15 minutes'
GROUP BY 1
ORDER BY denied DESC
LIMIT 10;"
```

A key rotation moments before the spike is the classic cause: if `key_load_failed` appears right after a rotation change, roll the rotation back rather than debugging forward. Denials clustered on one client usually mean that client's credentials or scopes changed, which is a support conversation, not an outage.

## Mitigation

```bash
# Roll back a bad signing key rotation
nwp identity keys rollback --to previous --reason "key_load_failed, INC-2461"

# Recycle pods to rebuild pools against a healthy database
kubectl -n platform rollout restart deploy/identity
```

If the database is the bottleneck, recycle pods gently and coordinate with the platform on-call first: identity shares its database cluster with other platform stores, and a tight restart loop turns one exhausted pool into several.

## Recovery

Issuance recovers before the fleet does, because cached tokens still age out on their one-hour TTL. Watch the 401 rate at the gateway fall to baseline over the following hour and post twice in #platform-oncall: once when issuance is green, once when client-facing 401s are green. The second message prevents the premature all-clear that leaves support answering confused merchants for another hour.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Issuance failing platform-wide | Platform staff engineer | #platform-oncall |
| Database saturation behind the failures | Infrastructure on-call | #infra-oncall |
| Suspected key compromise, not just failure | Security on-call, immediately | #security-oncall |

## Related

- [Identity Service](../services/identity.md) - the token model, key rotation and dependencies.
- [Config Service](../services/config-service.md) - the cache identity depends on and its TTL behavior.
- [Payment Gateway 5xx spike](../runbooks/payment-gateway-5xx-spike.md) - when auth failures masquerade as gateway errors.
