-- phase: expand
-- Erasures not yet confirmed finished (domains/account/erasure.ts), recorded before their first step so the hourly retry
-- finds one that stopped anywhere. Personal data: the DID, which is public, and when the erasure began; deleted once
-- the retry finds the member's user gone, or when the account signs in again.
CREATE TABLE "app"."erasure_pending" (
	"did" types.did PRIMARY KEY,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
-- query: src/adapters/postgres/erased-members.ts
-- why: speed
CREATE INDEX "erasure_pending_next_at" ON "app"."erasure_pending" ("next_at");
--> statement-breakpoint
-- backend records an erasure, lists the due ones, spaces out a failed one, and deletes the row when it is done.
GRANT SELECT, INSERT, DELETE, UPDATE (next_at, attempts) ON app.erasure_pending TO backend;
