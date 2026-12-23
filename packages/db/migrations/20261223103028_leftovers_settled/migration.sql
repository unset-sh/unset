-- phase: expand
-- Whether what an erased member's plugins may have left was cleaned once more, a day or later after the erasure
-- (apps/api libs/postgres/erased-members.ts `again`). Everyone erased before this is due once.
ALTER TABLE "app"."erased_member" ADD COLUMN "settled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
GRANT SELECT (settled), UPDATE (settled) ON app.erased_member TO backend;
