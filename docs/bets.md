---
title: The bets Unset is making
description: Five foundational choices, what each assumes, what would break it, how we would notice, and the way back.
params:
  doc_kind: explanation
---

# The bets Unset is making

Five foundational choices would be costly to reverse. For each one, this page records what we assume, what would prove that assumption wrong, how we would notice, and what we would do then. Read it before building on one of them. Update it when an assumption changes. Each entry records a decision Alex made. A new choice gets a new entry, and an old entry is not rewritten.

## 1. Members' private data lives only in atproto spaces

- **Decision:** private cards, the relationship graph, preferences and the chat key copy live in spaces on the member's own PDS, with no fallback store. Private data is never kept in Unset's Postgres (Alex, 2026-12-02 and 2026-12-08, decision 13).
- **Assumes:** spaces reach a stable release with the access semantics we use, and members' PDS hosts support them.
- **Would break it:** a breaking rename or a change of semantics; a popular PDS without spaces; account migration that loses spaces.
- **How we notice:** the [spaces check](protocol/spaces.md#running-the-check) fails on a new PDS image, or a member's PDS answers "unsupported".
- **Way back:** follow the new semantics in the adapters (`space-repo.ts`, `space-reader.ts`), which are the only code that speaks to spaces. Members on a PDS without spaces keep their public page and lose private features. A Postgres store stays ruled out. [Spaces](protocol/spaces.md) has the details.

## 2. Messaging runs on Matrix with encryption in the browser

- **Decision:** direct messages run on our own Synapse (`apps/chat-server-policy`) behind the chat door on a separate origin. Keys are held on the device, and one passkey unlocks chat (decision 19).
- **Assumes:** non-technical members can get through key setup and recovery, and one Synapse with its policy module is enough for the first communities.
- **Would break it:** members losing their history because they lose keys, a first direct message failing for a new recipient, or a Synapse or Matrix SDK upgrade breaking the policy module.
- **How we notice:** support reports, the chat browser test (`apps/web/e2e/chat.e2e.ts`), and the policy module's tests on each Synapse bump.
- **Way back:** chat is isolated on its own origin, database schema and services, so it can be changed or removed without touching profiles. The encrypted key copy lives in the member's private space, not with us.

## 3. Release-candidate framework versions

- **Decision:** Elysia 2.0.0-rc.6 with Eden Treaty 2.0.0-rc.1 and the matching OpenAPI plugin, and Drizzle ORM and Kit 1.0.0-rc.6 (Alex, 2026-11-30). Any other release candidate needs his approval, given so far only for Elysia's next one, in N08 ([stack](stack.md)). SvelteKit 3.2 and Bun 1.4.5 are stable releases ([stack](stack.md)).
- **Assumes:** these reach a final release without breaking the route contracts or the migration format we depend on.
- **Would break it:** a final release that changes route option order, the Eden types, or Drizzle's migration folder format, or a security advisory with no fix on the release candidate.
- **How we notice:** the dependency advisory check (`scripts/audit-advisories.ts`), whose 1.x Elysia advisories do not map onto the release candidate, so read Elysia's releases by hand; and `db:check` together with the live contract tests on each bump.
- **Way back:** versions are pinned exactly and wait 72 hours. Route schemas, not code, are the API contract, and migrations are plain SQL that the runner applies under our own lint, so a move to another release changes adapters and route files rather than data.

## 4. One VM per environment, on Coolify

- **Decision:** staging and the first production each run as one Docker Compose application on one homelab VM, deployed by Coolify. Real production moves to k3s later (decision 32). Deploy outages are accepted until then (decision 31). Nightly backups started on staging under decision 1, to a separate RustFS on the same host ([staging backups](../deploy/environments/staging/backup/README.md)); an off-site copy is a later change of settings.
- **Assumes:** one host's memory and CPU carry beta traffic (33 services in the staging file, one-shot jobs included, with about 20 GiB of memory limits), and a short restart per deploy is acceptable.
- **Would break it:** sustained load past the host, a disk or host failure before backups are off-site, or a deploy outage during real use.
- **How we notice:** Coolify's container metrics, `docker stats` against the memory caps in `compose.yaml`, and the [Postgres connection budget](../scripts/staging-connection-budget.test.ts).
- **Way back:** services are already separate containers with their own limits, networks and secrets, so the move to k3s is a change of where they run, not of how they are split. Production needs its own environment folder, identity and keys first ([deployment guide](../deploy/README.md)).

## 5. Communities are Atmosphere Groups

- **Decision:** communities run on Bluesky's `group-host` (0.13.0, pinned by digest) with `org.atgrp.*` lexicons, and Unset is an Atmosphere Groups app. Only page and card extensions stay under `sh.unset.*` (Alex, 2026-12-07).
- **Assumes:** the Groups spec and `group-host` keep their contract through 1.0, and other apps adopt them.
- **Would break it:** a breaking spec change, `group-host` being abandoned, or group DIDs minted before the spec is stable needing migration.
- **How we notice:** `group-host` release notes, and our group-host adapter tests (`apps/api/src/libs/atproto/group-host/`) on each image bump.
- **Way back:** groups are ordinary atproto accounts with their own DIDs and repos, so their data is portable to another host that speaks the protocol. Staging group DIDs are written to staging's own PLC directory, not the public one (decision 33).
