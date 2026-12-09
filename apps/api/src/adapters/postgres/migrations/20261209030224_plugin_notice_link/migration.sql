-- phase: expand
-- A plugin's notice names its plugin, whose page it opens, and a place in that page; the plugin's notices are counted
-- by it. The earlier release writes neither column, so the new check (NOT VALID: both columns are new) holds for it.
ALTER TABLE "app"."notification" ADD COLUMN "plugin" text;--> statement-breakpoint
ALTER TABLE "app"."notification" ADD COLUMN "plugin_place" text;--> statement-breakpoint
ALTER TABLE "app"."notification" ADD CONSTRAINT "notification_plugin" CHECK (("plugin" IS NULL OR "reason" = 'plugin') AND ("plugin_place" IS NULL OR "plugin" IS NOT NULL) AND ("plugin" IS NULL OR length("plugin") BETWEEN 2 AND 40) AND ("plugin_place" IS NULL OR length("plugin_place") BETWEEN 1 AND 200)) NOT VALID;--> statement-breakpoint
GRANT SELECT (plugin, plugin_place), INSERT (plugin, plugin_place) ON app.notification TO backend;
