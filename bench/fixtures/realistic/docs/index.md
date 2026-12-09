# Northwind Payments documentation

The engineering documentation set for the Northwind Payments platform: services, runbooks, playbooks, guides, decisions, reference and research in progress.

## services

- [Config Service](services/config-service.md) - Holds service configuration and feature flags, served through a short-lived read-through cache.
- [Data Pipeline](services/data-pipeline.md) - Moves platform events into the warehouse and keeps the curated tables finance and risk report from.
- [Fraud Scoring](services/fraud-scoring.md) - Scores card authorizations for fraud risk and returns an approve, review or decline decision to the gateway.
- [FX Rate Service](services/fx-rate-service.md) - Serves exchange rates used to convert payout and settlement amounts between currencies.
- [Identity Service](services/identity.md) - Issues and verifies the API keys, client credentials and service tokens every caller presents to the platform.
- [Ledger](services/ledger.md) - The double-entry, append-only ledger that records every money movement on the platform and publishes each posting as an event.
- [Notification Service](services/notification-service.md) - Turns platform events into merchant-facing and internal notifications across email, SMS and push channels.
- [Payment Gateway](services/payment-gateway.md) - The public payments API of Northwind Payments: it authorizes, captures and refunds payments and keeps client retries safe with idempotency keys.
- [Payout Orchestrator](services/payout-orchestrator.md) - Moves funds from platform accounts to merchant bank accounts, with risk gating, rate locking and bounded retry handling for bank transfers.
- [Settlement Scheduler](services/settlement-scheduler.md) - Opens and closes settlement cutoff windows on schedule so the Settlement Worker assembles and submits batches at the right times.
- [Settlement Worker](services/settlement-worker.md) - Assembles captured payments into settlement batches, converts currencies with FX quotes and posts the settlement entries to the ledger.
- [Webhook Dispatcher](services/webhook-dispatcher.md) - Delivers signed webhook events to merchant endpoints with bounded retries, a dead-letter queue and merchant-managed subscriptions.

## runbooks

- [Data pipeline lag over SLO](runbooks/data-pipeline-lag.md) - Finds and fixes the stage holding the warehouse behind the ledger.
- [Dead-letter queue growth](runbooks/webhook-dispatcher-dlq.md) - Replays and resolves dead-lettered webhook events before they age out.
- [Fraud scoring latency burn](runbooks/fraud-scoring-latency.md) - Responds to latency burn on the fraud scoring path before authorization latency is at risk.
- [Identity token issuance failures](runbooks/identity-token-outage.md) - Restores OAuth2 token issuance when the Identity Service stops issuing tokens.
- [Ledger failover to the secondary region](runbooks/ledger-failover.md) - Promotes the ledger standby when the primary region can no longer serve postings.
- [Ledger reconciliation drift](runbooks/ledger-reconciliation-drift.md) - Investigates and repairs disagreement between ledger balances and every copy derived from them.
- [Payment Gateway 5xx spike](runbooks/payment-gateway-5xx-spike.md) - Triage for a sudden rise in 5xx responses from the public Payments API.
- [Payout transfers stuck in processing](runbooks/payout-stuck-transfers.md) - Moves payout transfers stuck in processing to a terminal state without double-paying.
- [Settlement batch stuck in PENDING](runbooks/settlement-batch-stuck.md) - Unsticks a settlement batch that stops advancing through its lifecycle in PENDING.
- [Webhook delivery backlog](runbooks/webhook-backlog.md) - Drains a Webhook Dispatcher delivery backlog before merchant endpoints fall permanently behind.

## playbooks

- [Capacity planning](playbooks/capacity-planning.md) - Keeps stores and topics ahead of peak traffic through the quarterly review.
- [Change management](playbooks/change-management.md) - Classifies changes and routes them through the right approval and window.
- [Deploy checklist](playbooks/deploy-checklist.md) - Ships a service deploy through canary stages with a clean rollback path.
- [Incident review](playbooks/incident-review.md) - Runs the blameless review an incident owes once the page is over.
- [On-call handoff](playbooks/on-call-handoff.md) - Hands the weekly on-call rotation between engineers without losing open threads.
- [Vendor escalation](playbooks/vendor-escalation.md) - Escalates bank and FX provider incidents through the right tier fast.

## guides

- [Creating webhook subscriptions](guides/webhook-subscriptions.md) - How to register an HTTPS endpoint with Northwind Payments and subscribe it to webhook events.
- [Creating webhook subscriptions (v1)](guides/webhook-subscriptions-v1.md) - The retired guide to registering webhook subscriptions on the v1 endpoints; kept for existing integrations.
- [Errors and retries](guides/errors-and-retries.md) - How the Northwind Payments API reports errors and when it is safe to retry a failed request.
- [Handling webhook failures](guides/handling-webhook-failures.md) - How to diagnose, replay, and recover from failed and dead-lettered webhook deliveries.
- [Idempotent payments](guides/idempotent-payments.md) - How to write payment requests that are safe to retry without creating duplicate charges.
- [Integrating payouts](guides/integrating-payouts.md) - How to send payouts to bank accounts through the Payout Orchestrator and track them to completion.
- [Paginating list endpoints](guides/paginating-list-endpoints.md) - How to walk large result sets from the Northwind Payments API with cursor pagination.
- [Using the sandbox](guides/using-the-sandbox.md) - How to integrate against the Northwind Payments sandbox before touching live money.

## decisions

- [Adopting Kafka for event delivery](decisions/adopt-kafka-for-events.md) - Why Northwind Payments routes service events through Kafka topics instead of point-to-point calls.
- [API rate limits (v1)](decisions/api-rate-limits-v1.md) - The retired flat request budget for the v1-era API; kept for history and for clients still migrating.
- [API rate limits (v2)](decisions/api-rate-limits-v2.md) - The current per-client request budget for the Northwind Payments API and how clients are throttled.
- [Deprecating the v1 API](decisions/deprecate-v1-api.md) - The timeline and rules for retiring the /v1 API paths in favor of /v2.
- [Error code taxonomy](decisions/error-code-taxonomy.md) - The single error envelope and the rules for assigning classes, codes, and retryability across the API.
- [Event-sourcing the ledger](decisions/ledger-event-sourcing.md) - Why the ledger is an append-only event stream and how balances are derived by replay.
- [HMAC webhook signatures](decisions/webhook-signature-scheme-hmac.md) - How Northwind Payments signs webhook deliveries and how receivers verify them.
- [Multi-region standby](decisions/multi-region-standby.md) - How Northwind Payments runs across two active regions and keeps an asynchronous standby for the ledger.
- [Severity definitions](decisions/severity-levels.md) - The shared SEV-1 to SEV-4 vocabulary for incidents at Northwind Payments and what each level demands.
- [Snapshot storage for the ledger](decisions/ledger-snapshot-storage.md) - The retired approach of periodic balance snapshots used for ledger rebuilds and restores.

## reference

- [API changelog](reference/api-changelog.md) - The dated, reverse-chronological record of changes to the Northwind Payments public API surface.
- [Chargeback](reference/chargeback.md) - The record of a cardholder's dispute that pulls a settled payment back through investigation and possible reversal.
- [decided_by](reference/decided-by.md) - Connects a service or runbook to the decision whose rules it currently implements or follows.
- [Error codes](reference/error-codes.md) - The full table of error codes the Northwind Payments API returns, with their HTTP statuses, meanings and retryability.
- [explains](reference/explains.md) - Connects a guide to the service or runbook whose concepts and workflows it teaches in depth.
- [Idempotency Key](reference/idempotency-key.md) - The client-supplied value that makes a retried payment request safe by tying retries to one stored response.
- [Ledger Entry](reference/ledger-entry.md) - The immutable double-entry record of one money movement, published as an event for every consumer of the ledger.
- [Merchant Account](reference/merchant-account.md) - The account that scopes a merchant's identity, keys, balances and payment objects on the platform.
- [Payment Intent](reference/payment-intent.md) - The object that tracks one attempt to charge a customer through its lifecycle, from creation to a terminal state.
- [Payout](reference/payout.md) - The instruction that moves funds from the platform to a merchant bank account, executed by the Payout Orchestrator.
- [Regions and cells](reference/regions-and-cells.md) - Where the Northwind Payments platform runs: the active AWS regions, the standby-only region, and the cell layout inside each cluster.
- [reviewed_in](reference/reviewed-in.md) - Connects a playbook to the decision whose standard the playbook's review steps enforce.
- [runbook_for](reference/runbook-for.md) - Connects a runbook to the service whose incidents and alerts it is written for.
- [Settlement Batch](reference/settlement-batch.md) - The record the Settlement Worker assembles and advances through its lifecycle from open to closed.
- [SLO definitions](reference/slo-definitions.md) - The measurement model behind every service SLO at Northwind Payments: indicators, objectives, error budgets and burn alerts.
- [Webhook Event](reference/webhook-event.md) - The record of one platform occurrence that the Webhook Dispatcher signs and delivers to merchant endpoints.

## research

- [Ledger sharding options](research/ledger-sharding-options.md) - A survey of ways to shard the ledger's posting path and balances as volume grows, with the constraints any option must respect.
- [Payout routing optimization](research/payout-routing-optimization.md) - How payouts could be routed across rails and destination banks to cut failures and cost, and what the orchestrator would need to decide it.
- [Real-time fraud model evaluation](research/real-time-fraud-model-evaluation.md) - The running evaluation of candidate fraud scoring models against the deployed baseline, and the criteria a candidate must clear to be promoted.
- [Webhook delivery guarantees survey](research/webhook-delivery-guarantees-survey.md) - A survey of the delivery guarantees the Webhook Dispatcher can honestly make, and what strengthening them would cost.

Sections: services, runbooks, playbooks, guides, decisions, reference, research.
