-- phase: expand
-- A community grant that does not open as its member leaves or deletes their account moves to `group_grant_end` as it
-- is, for the same 24 hours: `sealed_as` is the row of `group_grant` it stays sealed to, so it names both, which the
-- others do not. `leaving_since` and `leave_check_at` are set while a member leaves a community: since when, and when to ask
-- its host next whether they have left (apps/api libs/postgres/group-grant-ends.ts).
ALTER TABLE "app"."group_grant" ADD COLUMN "leaving_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."group_grant" ADD COLUMN "leave_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."group_grant_end" ADD COLUMN "sealed_as" text;--> statement-breakpoint
GRANT SELECT (leaving_since, leave_check_at), UPDATE (leaving_since, leave_check_at) ON app.group_grant TO backend;
