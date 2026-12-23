-- phase: expand
-- Pages whose audiences may hold other copies than the page says (apps/api domains/profile/copies.ts). Personal data: the
-- DID, for as long as a publication is owed; it goes with the account. An older image neither writes nor clears a row.
CREATE TABLE "app"."page_unpublished" (
	"did" types.did PRIMARY KEY,
	"version" uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE, UPDATE (version, since) ON app.page_unpublished TO backend;
--> statement-breakpoint
-- An older image or indexer changes only the due time, so a try compares that too (apps/api page-changes.ts). The
-- table is rewritten under its lock: it holds one short row per member at most.
ALTER TABLE "appview"."page_change" ADD COLUMN "version" uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL;
