-- phase: expand
-- A consent that lapsed: the plugin was gone from what Core offers, or the database was restored. The plugin is off until
-- its member accepts it again. An older image does not read the column and so still runs such a plugin.
ALTER TABLE "app"."plugin_installation" ADD COLUMN "ask_again" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
GRANT SELECT (ask_again), INSERT (ask_again), UPDATE (ask_again) ON app.plugin_installation TO backend;
