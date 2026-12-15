-- phase: expand
-- Which way an erasure was queued: the member's own deletion, or the sweep of an abandoned sign-up, which the retry
-- checks again before erasing because the member may have come back since.
ALTER TABLE "app"."erasure_pending" ADD COLUMN "kind" text DEFAULT 'deletion' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."erasure_pending" ADD CONSTRAINT "erasure_pending_kind" CHECK ("kind" IN ('deletion', 'abandoned')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "app"."erasure_pending" VALIDATE CONSTRAINT "erasure_pending_kind";
--> statement-breakpoint
-- A new erasure of a DID still queued starts its clock again, and the sweep never turns a deletion into its own kind.
GRANT UPDATE (since, kind) ON app.erasure_pending TO backend;
