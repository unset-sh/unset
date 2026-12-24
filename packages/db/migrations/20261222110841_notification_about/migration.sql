-- phase: expand
-- The member a follow or friend notification is about. `topic` holds the handle they had when it was sent, so their
-- erasure could not find it once they had another (libs/postgres/member-rows.ts). Entries from before stay null: they
-- are matched by `topic`, and none outlives 30 days.
ALTER TABLE "app"."notification" ADD COLUMN "about" "types"."did";--> statement-breakpoint
GRANT SELECT (about), INSERT (about) ON app.notification TO backend;
