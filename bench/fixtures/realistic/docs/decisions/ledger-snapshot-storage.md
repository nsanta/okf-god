---
type: Decision
title: Snapshot storage for the ledger
description: "The retired approach of periodic balance snapshots used for ledger rebuilds and restores."
tags: [ledger, snapshots, v1]
status: deprecated
superseded_by: ./ledger-event-sourcing.md
generated: { by: "northwind-docs/payments-core", at: "2025-11-12" }
---

# Snapshot storage for the ledger

This decision is retired; the current decision is [Event-sourcing the ledger](./ledger-event-sourcing.md).

## Context

Rebuilding ledger balances after corruption or a bad migration needs a
starting point. Replay from raw history was considered too slow with the
tooling of the time, so the ledger wrote periodic balance snapshots to object
storage: a consistent copy of every account balance, taken while blocking
writes briefly, uploaded as a single file per snapshot.

The rotation ran nightly. Each snapshot covered the balances as of a stream
position recorded in the manifest, so a snapshot could be compared against
later artifacts, but the tooling to use that position for a partial replay did
not exist yet, and that gap is where most of the pain came from.

## Decision

The ledger scheduled snapshots and uploaded each one to object storage with a
manifest recording the snapshot time, the covered stream positions, and a
checksum:

```json
{
  "snapshot_id": "snap_2025_11_02",
  "accounts": 184223,
  "checksum": "sha256:5b1c9f2a77d04e1c",
  "uploaded_at": "2025-11-02T03:20:44Z"
}
```

A restore meant: fetch the newest healthy snapshot, load it into a scratch
table, and point read traffic at the result. Two consecutive healthy snapshots
were required before an older one was pruned, so a silently corrupt upload
never became the only copy.

Snapshots were taken with writes held briefly, which showed up as a latency
blip on large days. The upload was verified by re-reading the checksum before
the previous snapshot was pruned, and a snapshot that failed verification was
discarded and retried the next night rather than shipped.

## Consequences

- Restores were fast but stale. Everything after the snapshot had to be
  reconstructed by hand from logs, which is where reconciliation drift cases
  came from.
- Snapshots blocked writes briefly at peak hours on large days, and a failed
  upload put the whole rotation at risk.
- Auditors could not see intermediate history. Snapshots answered "what was
  the balance", never "how did it get there".
- The rotation had a failure mode that was invisible until a restore: a
  checksum-verified file could still be semantically stale if the position it
  covered was behind what the operators assumed.
- Archives were cheap and useful for audits of "what was the balance on date
  X", which is why the files outlive the decision.

## Status

Deprecated in February 2026 when event sourcing replaced rebuilds from
snapshots with replays of the event stream. Existing snapshots remain in
object storage for archives; no new ones are written.
