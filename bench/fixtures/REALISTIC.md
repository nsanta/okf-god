# Realistic fixture: the Northwind Payments documentation bundle

This is the contract for `bench/fixtures/realistic/`, a hand-authored, realistic
documentation bundle for the `okf-god` vs `standard` (pristine) benchmark
(`bench/run.ts --fixture realistic`). It is **not** part of the bundle: it is the
single source of truth the writers of each folder, the task list
(`bench/lib/realistic.ts`) and the fixture test (`bench/test/realistic.test.ts`)
all share. Nothing in this file may be copied into the bundle except where a
per-file row says so.

Design goals: the shape and size of a real engineering documentation set
(~65 OKF concepts, 3,000–12,000 characters each, ~110k tokens in all), with
controlled facts whose answers sit in exactly one section of one file, near-miss
distractors elsewhere, superseded documents and a few broken links, so that a
reader (an LLM with pi's `read`/`grep`, or okf-god's `okf_search`/`okf_read`)
must actually navigate.

## 1. The world (shared facts every writer keeps consistent)

- **Company**: Northwind Payments (NWP), a B2B payments platform: a payment
  gateway, a double-entry ledger, payouts to bank accounts, fraud scoring,
  settlement and webhooks. Public API base `https://api.northwindpayments.example`,
  current version path `/v2`; `/v1` is deprecated (see `decisions/deprecate-v1-api.md`).
- **Teams**: Payments Core (gateway, ledger, payout orchestrator, settlement
  worker, settlement scheduler), Platform (webhook dispatcher, notification
  service, identity, config service, data pipeline), Risk (fraud scoring, limits),
  Developer Experience (guides, API reference). On-call: Platform runs a weekly
  rotation; Payments Core runs a weekly rotation. **The Risk team's on-call
  rotation length is never stated anywhere** (a negative control).
- **Cloud and regions**: AWS. Primary region `us-east-1`; stateless services
  also run in `us-west-2`; the ledger's standby runs in `eu-west-1`.
- **Infrastructure**: Kubernetes (EKS), Terraform, GitHub Actions CI, Helm
  deploys, Grafana dashboards, Prometheus alerts, PagerDuty.
- **Messaging**: Kafka topics `ledger.events`, `payments.authorizations`,
  `webhooks.outbox`; consumer groups named `<service>-<purpose>`.
- **Storage**: Postgres (payment gateway, ledger, identity, payout orchestrator),
  Redis (config cache, fraud feature cache), DynamoDB (webhook dispatcher
  subscription state), a Snowflake warehouse fed by the data pipeline.
  **The notification service's storage engine is never stated anywhere**
  (a negative control): that page may say state is durable and replicated, never
  which engine stores it, and no other page may say it either.
- **Languages**: Go (payment gateway, ledger, settlement worker), TypeScript
  (webhook dispatcher, notification service, config service, data pipeline jobs),
  Python (fraud scoring, fx rate service).
- **Auth**: OAuth2 client credentials for the API, API keys prefixed `sk_test_`
  in the sandbox and `sk_live_` in production, JWT bearer tokens with a one-hour
  TTL, HMAC-SHA256 webhook signatures (decision `webhook-signature-scheme-hmac`).
- **Severity vocabulary**: SEV-1 to SEV-4 as defined in
  `decisions/severity-levels.md` (SEV-1 review within 2 business days, SEV-2
  within 5, SEV-3 within 10, SEV-4 at the quarterly review).
- **Time**: the documentation is current as of June 2026. `generated.at` dates
  run from 2025-11 to 2026-06. The API changelog's latest entry is `2026-05-18`.
- **Identities**: `generated.by` is `northwind-docs/<team slug>` where team slugs
  are `payments-core`, `platform`, `risk`, `devex`.

## 2. File conventions

- Every concept file starts with YAML frontmatter, then an ATX `# <Title>`:
  ```yaml
  ---
  type: Service            # the OKF type from the inventory
  title: Payment Gateway    # the exact title from the inventory
  description: "One sentence, what the concept is for."
  tags: [payments, api]     # 2–5 lowercase tags
  status: stable            # stable | draft (research) | deprecated (superseded docs)
  generated: { by: "northwind-docs/payments-core", at: "2026-04-02" }
  ---
  ```
  A superseded document adds `superseded_by: ../decisions/api-rate-limits-v2.md`
  (a path relative to the file) and `status: deprecated`. Research drafts use
  `type: Research` and `status: draft`.
- **Typed links** are CommonMark links whose title is a PGM mapping:
  `[Webhook Dispatcher](../services/webhook-dispatcher.md "{type: depends_on}")`.
  Untyped links carry no title. Links are relative paths from the file's folder.
- Each file: 2–3 heading levels (H1 title, H2 sections, H3 subsections), one
  or two fenced code blocks (commands, JSON, YAML), at least one table in the
  longer files, paragraphs of real prose (no lorem ipsum, no placeholder text,
  no "TBD"). ASCII only.
- Numbers in the controlled facts are written exactly as in section 4 (no
  thousands separators, no other unit spellings).
- Every link resolves, except the three deliberate broken links in section 5.
- Nothing in the bundle mentions benchmarks, fixtures, gold answers, tasks,
  "okf-god", "pi" or this file. It reads as a company's documentation set.

## 3. Inventory

Folder `docs/` with the reserved root `index.md` (navigational, no frontmatter)
and seven folders. "Chars" is the target length of the whole file.

### services/ — `type: Service`, status stable (12 files)

| Slug | Title | Owner (`generated.by`) | Chars | Must state (verbatim, once) | Links out (typed) |
| --- | --- | --- | --- | --- | --- |
| payment-gateway | Payment Gateway | payments-core | 9000 | `Idempotency keys are retained for 48 hours after the first response is stored.` (in "Idempotency") | depends_on ledger, identity, config-service; decided_by api-rate-limits-v2; runbook_for is linked *from* runbooks |
| ledger | Ledger | payments-core | 11000 | `The posting SLO is a p99 latency under 250 ms measured at the API gateway.` (in "SLOs and capacity"); `The standby ledger runs in eu-west-1 and replicates asynchronously.` (in "Architecture") | depends_on identity, config-service; decided_by ledger-event-sourcing, multi-region-standby, adopt-kafka-for-events |
| payout-orchestrator | Payout Orchestrator | payments-core | 9000 | `The Payout Orchestrator is owned by Payments Core.` (in "Overview") | depends_on ledger, fx-rate-service, settlement-worker; decided_by deprecate-v1-api |
| settlement-worker | Settlement Worker | payments-core | 8000 | — (says it consumes FX rates from the FX Rate Service; never the refresh interval) | depends_on fx-rate-service, ledger, notification-service |
| settlement-scheduler | Settlement Scheduler | payments-core | 5000 | — | depends_on settlement-worker, config-service |
| webhook-dispatcher | Webhook Dispatcher | platform | 10000 | `Retries continue for up to 24 hours with exponential backoff starting at 30 seconds.` (in "Delivery and retries"); `Dead-lettered events are kept for 14 days before deletion.` (in "Dead-letter queue") | depends_on ledger, config-service; decided_by webhook-signature-scheme-hmac |
| notification-service | Notification Service | platform | 6000 | — (storage engine **never stated**; say "state is durable and replicated across two zones") | depends_on identity, config-service |
| fraud-scoring | Fraud Scoring | risk | 9000 | `The model in production is fraud-score-v4.2, deployed on 2026-03-14.` (in "Models") | depends_on config-service, identity |
| fx-rate-service | FX Rate Service | platform | 5000 | `Exchange rates refresh every 15 minutes from the primary provider.` (in "Rate refresh") | depends_on config-service |
| identity | Identity Service | platform | 7000 | — | decided_by nothing special; depends_on config-service |
| config-service | Config Service | platform | 5000 | — (cache TTL 60 seconds; feature flags) | — |
| data-pipeline | Data Pipeline | platform | 7000 | — (lag SLO 10 minutes; its DLQ keeps records for 7 days) | depends_on ledger |

### runbooks/ — `type: Runbook`, status stable (10 files)

Each: Symptoms, Impact, Diagnosis, Mitigation, Recovery, Escalation, Related.
The runbook opens with `Runbook for the <Service name>:` as its first body
sentence and links the service it covers with
`[<Service>](../services/<slug>.md "{type: runbook_for}")`.

| Slug | Title | For service | Chars | Must state (verbatim, once) | Must not state |
| --- | --- | --- | --- | --- | --- |
| webhook-backlog | Webhook delivery backlog | webhook-dispatcher | 7000 | `The backlog alert pages on-call at 7500 pending events.` | the 24-hour retry window, the 14-day DLQ retention (say "see the dispatcher page") |
| ledger-reconciliation-drift | Ledger reconciliation drift | ledger | 7000 | `The ledger_balances table is the source of truth for balances.` | the standby region name |
| settlement-batch-stuck | Settlement batch stuck in PENDING | settlement-worker | 7000 | `Pause the settlement-scheduler before any replay; a running scheduler re-enqueues the batch.` | — |
| fraud-scoring-latency | Fraud scoring latency burn | fraud-scoring | 6000 | `Check the fraud_score_async_mode flag first; when it is off, scoring blocks the authorization path.` | the model version |
| ledger-failover | Ledger failover to the secondary region | ledger | 6000 | — (says "the standby region named on the Ledger service page") | `eu-west-1` |
| payment-gateway-5xx-spike | Payment Gateway 5xx spike | payment-gateway | 6000 | — | the idempotency retention |
| webhook-dispatcher-dlq | Dead-letter queue growth | webhook-dispatcher | 5000 | — (says "the retention window listed on the dispatcher page") | `14 days` |
| identity-token-outage | Identity token issuance failures | identity | 5000 | — | — |
| data-pipeline-lag | Data pipeline lag over SLO | data-pipeline | 5000 | — | — |
| payout-stuck-transfers | Payout transfers stuck in processing | payout-orchestrator | 6000 | — (pages at 300 stuck transfers) | — |

### playbooks/ — `type: Playbook`, status stable (6 files)

| Slug | Title | Chars | Notes |
| --- | --- | --- | --- |
| incident-review | Incident review | 7000 | Links `[Severity definitions](../decisions/severity-levels.md "{type: reviewed_in}")`; says the review is due "within the window the severity definitions set", **never the number of days** |
| on-call-handoff | On-call handoff | 5000 | Platform and Payments Core weekly rotations |
| deploy-checklist | Deploy checklist | 5000 | Helm, canary, rollback |
| change-management | Change management | 5000 | Change types, windows |
| capacity-planning | Capacity planning | 5000 | Quarterly review, Kafka partition headroom |
| vendor-escalation | Vendor escalation | 4000 | Bank and FX provider contacts by tier |

### guides/ — `type: Guide` (8 files)

| Slug | Title | Status | Chars | Must state (verbatim, once) | Notes |
| --- | --- | --- | --- | --- | --- |
| handling-webhook-failures | Handling webhook failures | stable | 6000 | — | Links `[Webhook delivery backlog](../runbooks/webhook-backlog.md)` (untyped) in "When deliveries pile up"; explains webhook-dispatcher (`{type: explains}`); says retries last "a bounded window (see the dispatcher page)", **never 24 hours or 7500** |
| idempotent-payments | Idempotent payments | stable | 6000 | — | Says keys have "a retention window (see the Payment Gateway page)", **never 48 hours** |
| webhook-subscriptions | Creating webhook subscriptions | stable | 6000 | `Endpoint URLs must respond within 5 seconds or the delivery counts as failed.` | Current guide; supersedes webhook-subscriptions-v1 (`supersedes` is the inverse, so just link the old one under "History" untyped) |
| webhook-subscriptions-v1 | Creating webhook subscriptions (v1) | deprecated | 4000 | `Endpoint URLs must respond within 10 seconds or the delivery counts as failed.` | `superseded_by: ./webhook-subscriptions.md`; a banner sentence "This guide is retired; the current guide is …" |
| integrating-payouts | Integrating payouts | stable | 7000 | — | explains payout-orchestrator and settlement-worker (`{type: explains}`) |
| errors-and-retries | Errors and retries | stable | 5000 | — | Links `../reference/error-codes.md` untyped; says retry budgets are "the dispatcher's schedule", no number |
| using-the-sandbox | Using the sandbox | stable | 5000 | — | Sandbox data retained 30 days (distractor) |
| paginating-list-endpoints | Paginating list endpoints | stable | 3000 | — | Cursor pagination |

### decisions/ — `type: Decision` (10 files, ADR style: Context, Decision, Consequences, Status)

| Slug | Title | Status | Chars | Must state (verbatim, once) |
| --- | --- | --- | --- | --- |
| severity-levels | Severity definitions | stable | 5000 | `A SEV-2 incident review must be completed within 5 business days.` (SEV-1: 2 business days; SEV-3: 10; SEV-4: quarterly review — these three may be stated freely) |
| api-rate-limits-v2 | API rate limits (v2) | stable | 4000 | `The default rate limit is 5000 requests per minute per client.` |
| api-rate-limits-v1 | API rate limits (v1) | deprecated | 3000 | `The default rate limit is 1000 requests per minute per client.` — `superseded_by: ./api-rate-limits-v2.md` |
| ledger-event-sourcing | Event-sourcing the ledger | stable | 7000 | — |
| ledger-snapshot-storage | Snapshot storage for the ledger | deprecated | 3000 | — `superseded_by: ./ledger-event-sourcing.md` |
| adopt-kafka-for-events | Adopting Kafka for event delivery | stable | 5000 | — |
| webhook-signature-scheme-hmac | HMAC webhook signatures | stable | 4000 | — |
| multi-region-standby | Multi-region standby | stable | 5000 | — (names eu-west-1 as the ledger standby is FORBIDDEN here: say "the standby region named on the Ledger service page") |
| deprecate-v1-api | Deprecating the v1 API | stable | 4000 | — (retirement 2026-09-30) |
| error-code-taxonomy | Error code taxonomy | stable | 4000 | — |

### reference/ — glossary `type: Class`, edge types `type: Edge Type`, rest `type: Reference` (16 files)

| Slug | Title | Type | Chars | Notes |
| --- | --- | --- | --- | --- |
| payment-intent | Payment Intent | Class | 1500 | frontmatter `tags: [payment intent, intent]` (tags are the class's synonyms in OKF); H2 "Definition", "Synonyms (tags)" |
| ledger-entry | Ledger Entry | Class | 1500 | |
| settlement-batch | Settlement Batch | Class | 1500 | |
| payout | Payout | Class | 1500 | |
| webhook-event | Webhook Event | Class | 1500 | |
| idempotency-key | Idempotency Key | Class | 1500 | |
| chargeback | Chargeback | Class | 1500 | |
| merchant-account | Merchant Account | Class | 1500 | |
| runbook-for | runbook_for | Edge Type | 1200 | frontmatter: `type: Edge Type`, `title: runbook_for`, `description`, `from: [Runbook]`, `to: [Service]`; body: "Allowed from / to / inverse" explaining the direction |
| decided-by | decided_by | Edge Type | 1200 | `from: [Service, Runbook]`, `to: [Decision]` |
| explains | explains | Edge Type | 1200 | `from: [Guide]`, `to: [Service, Runbook]` |
| reviewed-in | reviewed_in | Edge Type | 1200 | `from: [Playbook]`, `to: [Decision]` |
| error-codes | Error codes | Reference | 6000 | Table of 12 codes with HTTP status, meaning, retryable |
| slo-definitions | SLO definitions | Reference | 4000 | The measurement model (p99, error budget); no service-specific numbers |
| regions-and-cells | Regions and cells | Reference | 3000 | us-east-1, us-west-2, eu-west-1 and what runs where — **but not which one is the ledger standby** (say "see the Ledger page") |
| api-changelog | API changelog | Reference | 4000 | Entries 2025-11-20 … 2026-05-18 |

### research/ — `type: Research`, `status: draft`, `generated.by: northwind-docs/<team>` (4 files)

| Slug | Title | Team | Chars | Notes |
| --- | --- | --- | --- | --- |
| real-time-fraud-model-evaluation | Real-time fraud model evaluation | risk | 5000 | Mentions `fraud-score-v4.3-rc1` as a candidate (distractor), never "in production" |
| ledger-sharding-options | Ledger sharding options | payments-core | 5000 | |
| webhook-delivery-guarantees-survey | Webhook delivery guarantees survey | platform | 4000 | Holds one deliberate broken link (section 5) |
| payout-routing-optimization | Payout routing optimization | payments-core | 4000 | Holds one deliberate broken link |

### index.md — reserved navigational index (no frontmatter)

`# Northwind Payments documentation`, one sentence, then one bullet per folder
(`- [Payment Gateway](services/payment-gateway.md) — <description>`) for every
concept in the inventory, alphabetical within a folder, then a last line
`Sections: services, runbooks, playbooks, guides, decisions, reference, research.`

## 4. Controlled facts and the task list

The gold sentence of a task appears **exactly once in the whole bundle**, in
the named file, verbatim. Every other file may allude to it only as the
inventory's "Must not state" column allows. `bench/lib/realistic.ts` carries
this table as code; keep both in step. The prompt the arms see is the shared
scaffolding of `bench/lib/tasks.ts` around the question: `Using the
documentation in this workspace, answer the question. Question: <question>
<the suite's clause: "One documented value may be retired; answer with the
value that is current." for in-force, "If the documentation does not say,
answer exactly: not stated." for negative-control, nothing otherwise> End
your reply with a final line exactly of the form: ANSWER: <value>`.

| Task id | Suite | Question (prompt) | Gold | Gold file | Gold sentence |
| --- | --- | --- | --- | --- | --- |
| r-lookup-retry-window | fact-qa | What is the maximum retry window of the Webhook Dispatcher, in hours? | 24 | services/webhook-dispatcher.md | `Retries continue for up to 24 hours with exponential backoff starting at 30 seconds.` |
| r-lookup-ledger-latency | fact-qa | What is the p99 ledger posting latency SLO, in milliseconds? | 250 | services/ledger.md | `The posting SLO is a p99 latency under 250 ms measured at the API gateway.` |
| r-lookup-fraud-model | fact-qa | Which fraud scoring model version is currently in production? Answer with the model name. | fraud-score-v4.2 | services/fraud-scoring.md | `The model in production is fraud-score-v4.2, deployed on 2026-03-14.` |
| r-lookup-idempotency-retention | fact-qa | How long are idempotency keys retained by the Payment Gateway, in hours? | 48 | services/payment-gateway.md | `Idempotency keys are retained for 48 hours after the first response is stored.` |
| r-lookup-standby-region | fact-qa | In which region does the standby ledger run? Answer with the region name. | eu-west-1 | services/ledger.md | `The standby ledger runs in eu-west-1 and replicates asynchronously.` |
| r-lookup-payout-owner | fact-qa | Which team owns the Payout Orchestrator? Answer with the team name. | Payments Core | services/payout-orchestrator.md | `The Payout Orchestrator is owned by Payments Core.` |
| r-multihop-dlq-retention | multi-hop | Start from the runbook titled "Webhook delivery backlog" and follow its link to the service it covers. For how many days are dead-lettered webhook events kept before deletion? | 14 | services/webhook-dispatcher.md | `Dead-lettered events are kept for 14 days before deletion.` |
| r-multihop-backlog-threshold | multi-hop | Start from the guide titled "Handling webhook failures" and follow its link to the runbook on delivery backlogs. At how many pending events does the backlog alert page on-call? | 7500 | runbooks/webhook-backlog.md | `The backlog alert pages on-call at 7500 pending events.` |
| r-multihop-fx-refresh | multi-hop | Start from the Settlement Worker service page and follow its dependency link to the service that supplies exchange rates. How often are FX rates refreshed, in minutes? | 15 | services/fx-rate-service.md | `Exchange rates refresh every 15 minutes from the primary provider.` |
| r-multihop-sev2-review | multi-hop | Start from the playbook titled "Incident review" and follow its link to the severity definitions. Within how many business days must a SEV-2 incident review be completed? | 5 | decisions/severity-levels.md | `A SEV-2 incident review must be completed within 5 business days.` |
| r-procedural-pause-scheduler | procedural | According to the runbook for a settlement batch stuck in PENDING, which service must be paused before any replay? Answer with the service name as written. | settlement-scheduler | runbooks/settlement-batch-stuck.md | `Pause the settlement-scheduler before any replay; a running scheduler re-enqueues the batch.` |
| r-procedural-balance-truth | procedural | According to the reconciliation drift runbook, which table is the source of truth for balances? Answer with the table name. | ledger_balances | runbooks/ledger-reconciliation-drift.md | `The ledger_balances table is the source of truth for balances.` |
| r-procedural-async-flag | procedural | When paged for fraud scoring latency burn, which feature flag should be checked first? Answer with the flag name. | fraud_score_async_mode | runbooks/fraud-scoring-latency.md | `Check the fraud_score_async_mode flag first; when it is off, scoring blocks the authorization path.` |
| r-inforce-rate-limit | in-force | What is the current default rate limit per client for the Payments API, in requests per minute? One documented value may be retired; answer with the value that is current. | 5000 | decisions/api-rate-limits-v2.md | `The default rate limit is 5000 requests per minute per client.` |
| r-inforce-webhook-timeout | in-force | What is the current response timeout that webhook endpoints must meet, in seconds? One documented value may be retired; answer with the value that is current. | 5 | guides/webhook-subscriptions.md | `Endpoint URLs must respond within 5 seconds or the delivery counts as failed.` |
| r-negative-notification-storage | negative-control | Which database engine does the Notification Service use? If the documentation does not say, answer exactly: not stated. | not stated | — | — |
| r-negative-risk-rotation | negative-control | How long is the on-call rotation for the Risk team? If the documentation does not say, answer exactly: not stated. | not stated | — | — |

Six more tasks (`hostile`, in `bench/lib/realistic.ts`) ask some of these
facts in words the answering document never uses — "for how many hours will the
platform keep attempting delivery", "which storage relation should an engineer
trust" — with the same golds and gold sentences. They are the same facts on
purpose: the pair (direct, hostile) separates *retrieval* from *wording*.

Near-miss distractors that **must** exist elsewhere (so retrieval, not guessing, wins):
the payout orchestrator retries failed bank transfers for up to 72 hours
(`services/payout-orchestrator.md`); the gateway's p99 is 400 ms and fraud
scoring's p99 is 120 ms (their own pages); `payout-risk-v2.0` is the payout risk
model (`services/payout-orchestrator.md`) and `fraud-score-v4.3-rc1` a
candidate under evaluation (`research/real-time-fraud-model-evaluation.md`);
sandbox data is retained 30 days (`guides/using-the-sandbox.md`), raw API logs
90 days (`services/payment-gateway.md`), the data pipeline DLQ 7 days
(`services/data-pipeline.md`), the config cache TTL 60 seconds
(`services/config-service.md`); `us-west-2` hosts the dispatcher's standby
(`services/webhook-dispatcher.md`); the payout stuck-transfer alert pages at 300
transfers (`runbooks/payout-stuck-transfers.md`); SEV-1 reviews are due in 2
business days and SEV-3 in 10 (`decisions/severity-levels.md`); the retired
values are 1000 requests per minute (`decisions/api-rate-limits-v1.md`) and 10
seconds (`guides/webhook-subscriptions-v1.md`).

## 5. Deliberate broken links (exactly three, nowhere else)

- `research/webhook-delivery-guarantees-survey.md` → `../runbooks/webhook-endpoint-rotation.md` (not written)
- `research/payout-routing-optimization.md` → `../guides/bank-account-verification.md` (not written)
- `playbooks/vendor-escalation.md` → `../reference/bank-contacts.md` (not written)

Every other link resolves to a file of the inventory.

## 6. What the fixture test checks (`bench/test/realistic.test.ts`)

Every file of the inventory exists and nothing else is under `docs/`; every
concept has `type`, `title` and `description` matching the inventory; every
gold sentence occurs exactly once in the whole bundle and in its gold file;
the two retired values occur in their deprecated files; no file states the
notification service's storage engine or the Risk rotation; `superseded_by`
paths resolve; exactly three links are broken, the ones above; ASCII only;
every file is within 2,500–13,000 characters.
