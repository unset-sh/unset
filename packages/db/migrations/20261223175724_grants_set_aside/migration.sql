-- phase: expand
-- A member's grant that does not open is set aside like the others out of use, as it is stored in `oauth_session` and still
-- sealed to that row (sealed-columns.json `from`), so it can be ended if it opens within its week. A row has one of the
-- two. `tried_at` lets the hourly cleanup give each its turn, however many of them fail.
ALTER TABLE "app"."replaced_grant" ADD COLUMN "stored_jwe" types.jwe;--> statement-breakpoint
ALTER TABLE "app"."replaced_grant" ADD COLUMN "tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."replaced_grant" ALTER COLUMN "jwe" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."replaced_grant" ADD CONSTRAINT "replaced_grant_one_value" CHECK (num_nonnulls("jwe", "stored_jwe") = 1) NOT VALID;
--> statement-breakpoint
ALTER TABLE "app"."replaced_grant" VALIDATE CONSTRAINT "replaced_grant_one_value";
--> statement-breakpoint
GRANT UPDATE (stored_jwe, tried_at) ON app.replaced_grant TO backend;
