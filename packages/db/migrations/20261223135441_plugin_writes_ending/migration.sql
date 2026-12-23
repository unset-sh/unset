-- phase: expand
-- A consent that no longer covers storing, whose member's data server has not yet been told to refuse what the plugin was
-- still writing. An older image does not read the column, and what it leaves false is not made up for.
ALTER TABLE "app"."plugin_installation" ADD COLUMN "writes_ending" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
GRANT SELECT (writes_ending), INSERT (writes_ending), UPDATE (writes_ending) ON app.plugin_installation TO backend;
