# Indexer

Apply the [root instructions](../../AGENTS.md). This app is the write side of unset's AppView: it reads Tap's channel
(Bluesky's `indigo/cmd/tap`, which follows members' repos, checks their signatures and structure, backfills a repo when
it is added and delivers each event until it is acknowledged) and keeps `appview.record` and `appview.account` in step
with members' public `sh.unset.*` records. Alex chose Tap over Jetstream on 2026-12-02 (verified, backfilled, acked).
The API reads the index; this app never answers a request.
It runs from its own image (`Dockerfile`, built by `.github/workflows/image-staging-indexer.yml`), not the API's.

## Local rules

- The index is a projection, never a source of truth: the PDS is. Anything here can be dropped and filled again from Tap.
  Never write a fact into `appview` that a member's repo does not hold.
- It connects as role `indexer`, which sees schema `appview` (apps/api migration `appview`) and, in `app`, only the DID
  column of `app.erased_member`, so an erased member's records are not stored again. Never grant it more.
- An event is acknowledged only after it is stored; one the index can never hold (a message over 1.5 MiB, a record that
  fails its `sh.unset.*` lexicon, or a collection with none) is acknowledged and logged by reason, never by content.
  A record refused by its lexicon still deletes its earlier copy; a refused main page is stored as written instead,
  because a missing page reads as public and its `visibility` must apply.
  Writes stay idempotent, and an older revision never replaces a newer one, because Tap delivers at least once and
  several indexers may share the channel.
- A main page (`sh.unset.actor.page`, `self`) whose `visibility` changed is queued in `appview.page_change`, in the
  same transaction as its write, for the API's graph worker to bring the authorizer in line.
- Only `sh.unset.*` collections are indexed. Private (space) records never come through Tap and never land here.

## Completion checks

Run `bun run check` here (types, boundaries and tests). The store tests need the root compose's Postgres (`PGHOST`, `PGUSER`,
`PGPASSWORD`; the root `.env.test` sets them locally).
