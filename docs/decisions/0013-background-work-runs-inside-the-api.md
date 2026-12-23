# 0013. Background work runs inside the API; only untrusted work is isolated

Status: proposed. Date: 2026-12-15, corrected 2026-12-23.

## Context

Background work today is spread over a graph worker, a plugin worker, an indexer and hourly timers in the API, each
with its own loop, claims and retries. That is a hand-built job queue. BullMQ provides retries, schedules and
deduplication, and its workers can share the API's process, clients and rules. A separate process is worth its cost
only where it contains something: code or files we don't trust, kept away from secrets and the network.

## Decision

**Jobs.** We will run plain BullMQ workers inside the API process, on a Valkey used only for the queue. We will use
BullMQ's own retries with exponential backoff, schedulers and deduplication, with one connection and lifecycle file and
the handlers in their feature's module. No groups package, outbox framework, queue wrapper or claim loops of our own.

**Facts.** A job carries identifiers only: no code, email address or record content. What must happen is recorded in
Postgres, or as a pending intent on the member's PDS, before a job is enqueued; the job rereads the facts and the
permissions, and its effect is safe to repeat. The page change marker is committed together with the visibility it
belongs to. Reconciling at startup and on a schedule restores the jobs if the queue is lost. A failed enqueue is never
reported as success for work with no durable source. Plugin events are best effort.

**Queue Valkey.** Version 9.2, append-only file with fsync on every write, and `noeviction`. Completed jobs are removed
after 15 minutes or beyond 120,000 (adjustable), and failed ones are kept within a bound.

**Public records.** One active consumer in the API reads Tap through a small client of our own
(`apps/api/src/libs/tap/consume.ts`), until the official one passes two cases ([0022](0022-built-ins-and-proven-packages-first.md#exceptions)).
A lock in Postgres says which replica reads, and another takes over safely. An event is acknowledged only after its commit. Each
indexed repository has one nullable `lastDeleteRev`, the newest deletion revision seen. When a create or update would
insert a missing row and `event.rev <= lastDeleteRev`, the consumer verifies the record against the member's current
PDS; the comparison never rejects the event by itself. We will keep no tombstone per record.

**Isolated processes.** These stay outside the API process:

- The image worker decodes untrusted pictures, so it has a memory limit, no secrets and no network.
- Each plugin run gets its own workerd process ([0014](0014-plugins-are-approved-packages-run-in-isolation.md)).
- The migration job runs once, before a new version, under the migration role.

Chat's processes, msg-devices (chat devices and passkey locks) included, are not changed by this record.

## Exceptions

A process that needs a different runtime, or must be kept from the API's secrets, gets its own container, with a record
saying why.

## Consequences

Fewer processes, health checks and service credentials. A heavy job can now slow requests, so concurrency is bounded,
and shutdown closes the workers before the database pools. The existing workers and callbacks keep running until each
replacement has passed its checks ([what changes, and when](../current-status.md#rules-that-are-changing)).

## Alternatives considered

One process per kind of work from the API image (this record's first version): rejected, it isolates code we trust and
keeps the hand-built loops. A claim loop in Postgres: rejected, it rebuilds a queue. Hatchet: a workflow engine is more
than we need; it stays an option in the [toolbox](../toolbox.md). A tombstone per deleted record: rejected, it keeps a
trace of what a member deleted.

## Revisit when

A job measurably slows requests, or one kind of work needs to scale very differently from the API.

## Sources

- BullMQ: [going to production](https://docs.bullmq.io/guide/going-to-production) (append-only file, `noeviction`),
  [deduplication](https://docs.bullmq.io/guide/jobs/deduplication),
  [job schedulers](https://docs.bullmq.io/guide/job-schedulers) and
  [retries](https://docs.bullmq.io/guide/retrying-failing-jobs).
- atproto, [Tap client](https://github.com/bluesky-social/atproto/tree/main/packages/tap): `TapChannel` and
  at-least-once delivery with acknowledgements. We read it, and do not use it yet.
