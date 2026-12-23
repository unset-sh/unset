-- phase: expand
-- A notice about the account's security is dismissed by one session for itself: its id is kept here, and the notice stays
-- listed to the member's other sessions until its 30 days are over. The row, and these ids with it, goes with the member.
ALTER TABLE "app"."notification" ADD COLUMN "dismissed_by" uuid[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
GRANT SELECT (dismissed_by), UPDATE (dismissed_by) ON app.notification TO backend;
