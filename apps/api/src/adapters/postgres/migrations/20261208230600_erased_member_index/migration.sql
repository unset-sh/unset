-- phase: expand
-- Erasure (adapters/postgres/member-rows.ts) also drops the member's rows from the AppView's index, so unset.sh keeps no
-- copy of their public records (Alex, 2026-12-08). The indexer may add them again from a later event; reads skip any
-- DID in app.erased_member until the member signs in again.
GRANT DELETE ON appview.record, appview.account TO backend;
