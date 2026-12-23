-- phase: expand
-- When the database was restored from a backup (src/plugin-restore-cli.ts). The backup can be from before a plugin was
-- first approved or switched off, and app.plugin_switch then has no row that says so. An image from before this table
-- does not read it.
CREATE TABLE "app"."plugin_restore" (
	"at" timestamp with time zone PRIMARY KEY DEFAULT now()
);
--> statement-breakpoint
-- backend only reads it: the command writes with the migrator's login.
GRANT SELECT ON app.plugin_restore TO backend;
