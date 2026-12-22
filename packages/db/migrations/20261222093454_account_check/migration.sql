-- phase: expand
-- When an inactive account's PDS is next asked whether it is active again, and how often it was asked in vain. Both
-- defaults mean "nothing to ask", so an older indexer or backend works unchanged.
ALTER TABLE "appview"."account" ADD COLUMN "check_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appview"."account" ADD COLUMN "check_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- query: src/libs/postgres/account-checks.ts:take
-- why: speed
CREATE INDEX "account_check_due" ON "appview"."account" ("check_due_at") WHERE "check_due_at" IS NOT NULL;
--> statement-breakpoint
-- backend shows an account again once its PDS says it is active; it never writes whose row it is or its handle.
GRANT UPDATE (active, status, updated_at, check_due_at, check_attempts) ON appview.account TO backend;
