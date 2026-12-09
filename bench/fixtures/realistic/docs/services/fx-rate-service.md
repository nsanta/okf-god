---
type: Service
title: FX Rate Service
description: "Serves exchange rates used to convert payout and settlement amounts between currencies."
tags: [fx, rates, payouts]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-02-10" }
---

# FX Rate Service

## Overview

The FX Rate Service is the single source of exchange rates on the platform. The [Payout Orchestrator](../services/payout-orchestrator.md) converts payout amounts into the destination currency, the [Settlement Worker](../services/settlement-worker.md) converts settlement batches, and finance reporting reads the same quotes through the warehouse. Every quote carries the currency pair, the rate, the source and the quote time, so any consumer can answer which rate it used and when it was quoted.

The service is written in Python, is deliberately small, and runs in us-east-1 and us-west-2. Rates are held in memory on each instance and refreshed in the background from the providers. There is no merchant-facing surface; quotes are served to internal callers only, and the two consumers above are the only high-volume callers.

## Architecture

Each instance keeps an in-memory rate table seeded at boot and refreshed on a background schedule. The table is per region: each region seeds and refreshes independently, so a regional failure neither spreads nor blocks the other region's quotes.

The public shape of a quote:

```json
{
  "base": "USD",
  "quote": "EUR",
  "rate": 0.9184,
  "source": "primary",
  "quoted_at": "2026-06-01T09:45:00Z",
  "stale": false
}
```

The `stale` flag is set when the quote is older than the pair's freshness budget, and `source` says which provider produced the underlying rate. Historical rates are not served here; reporting reads them from the warehouse. Rounding is the caller's job: the service returns the market rate to full precision, and each consumer applies its own display and conversion rounding rules so finance and product agree on one definition per surface.

## Rate refresh

Exchange rates refresh every 15 minutes from the primary provider. The refresh job runs in both regions independently, so a refresh failure in one region never holds back the other. Pairs the primary provider does not cover are filled by the secondary provider on a slower hourly sweep, and a pair served by the secondary is marked as such in the quote's `source` field.

Quotes older than the pair's freshness budget are refused rather than served: the API returns a conversion-unavailable error, and the caller decides whether to fail the conversion or retry later. The freshness budget is 45 minutes for major pairs and 75 minutes for long-tail pairs; both are set in configuration rather than in code. This is why a provider outage degrades before it breaks: quotes go stale, callers see the `stale` flag, and only after the budget passes does refusal start.

## Dependencies

- [Config Service](../services/config-service.md "{type: depends_on}") - provider endpoints, the supported pair list and per-pair freshness budgets are read from configuration; last-known values keep the refresh loop running when configuration is briefly unreachable.

Provider credentials come from the secrets manager. There are no other runtime dependencies; the rate table is self-contained on each instance, which is what keeps the read path fast and the failure modes few.

## SLOs and capacity

| Indicator | Target | Notes |
| --- | --- | --- |
| Quote p99 latency | 40 ms | Served from memory |
| Refresh job success, per day | 99.9% | Measured per region |
| API availability, 30 days | 99.95% | Internal callers only |
| Currency pairs supported | 27 | Major pairs refreshed from the primary provider |

Peak quote volume is 300 quotes per second during settlement windows. Capacity is mostly memory and scheduler headroom; the service scales horizontally, and each instance refreshes independently, so scale-out never multiplies provider load beyond the two regional refresh jobs.

## Failure modes

| Failure | Behaviour | On-call action |
| --- | --- | --- |
| Primary provider outage | Quotes are served stale until the freshness budget passes, then refused | Follow the vendor escalation path; confirm the secondary sweep is filling its pairs |
| Refresh job failure | The pair keeps its last quote and the stale flag is set | Inspect the refresh job logs; restart the job before restarting instances |
| Pair missing | The API returns a not-found error for that pair | Verify the pair list in configuration; the pair may be long-tail only |
| Config unreachable | Last-known endpoints and budgets stay in force | Bring configuration back; the refresh loop does not stop on stale settings |

A provider incident is a vendor problem before it is a code problem. The escalation contacts are listed by tier in the vendor escalation playbook, and the secondary provider is the first line of mitigation; code changes during a provider outage are limited to what the configuration service can express.

## Runbooks

No dedicated runbook exists for this service. Provider outages follow [Vendor escalation](../playbooks/vendor-escalation.md); everything else pages the Platform rotation, with the handoff checklist in [On-call handoff](../playbooks/on-call-handoff.md).

## Ownership

- **Team**: Platform. The service follows the Platform weekly on-call rotation.
- **Escalation**: PagerDuty service `platform-fx-rates`; incidents are classified with the [severity definitions](../decisions/severity-levels.md).
- **Dashboards**: Grafana `fx-rate-service / freshness`; alerts `FxRefreshFailure` and `FxStaleQuotes` fire to PagerDuty.
- **Code**: `platform/fx-rate-service` in the monorepo.
