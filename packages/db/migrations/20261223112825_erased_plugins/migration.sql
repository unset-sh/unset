-- phase: expand
-- Which plugins an erased member had installed, so what those stored late is found although the installations are gone
-- and the catalogue may not list the plugin (apps/api libs/postgres/erased-members.ts). Emptied once that is cleaned.
-- Members erased before this, or by an image that does not write it, have none kept: the catalogue is asked for them.
ALTER TABLE "app"."erased_member" ADD COLUMN "plugins" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
GRANT SELECT (plugins), INSERT (plugins), UPDATE (plugins) ON app.erased_member TO backend;
