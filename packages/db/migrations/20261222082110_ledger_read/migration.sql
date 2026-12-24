-- phase: expand
-- Lets the processes that check the schema at startup (packages/db schema-state.ts) read which migrations are applied.
-- Reading only: the ledger is written by migrator alone.
GRANT USAGE ON SCHEMA drizzle TO backend, indexer;
--> statement-breakpoint
GRANT SELECT ON drizzle.__drizzle_migrations TO backend, indexer;
