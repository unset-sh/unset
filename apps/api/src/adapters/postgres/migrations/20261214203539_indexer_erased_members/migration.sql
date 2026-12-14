-- phase: expand
-- The indexer skips records of a DID whose unset.sh account was erased, so a later Tap event cannot bring back the copy
-- erasure deleted (apps/indexer store.ts). It reads the DID column of app.erased_member only: not when, and nothing
-- else in `app`.
GRANT USAGE ON SCHEMA app TO indexer;
--> statement-breakpoint
GRANT SELECT (did) ON app.erased_member TO indexer;
