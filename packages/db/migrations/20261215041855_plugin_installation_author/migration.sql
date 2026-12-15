-- phase: expand
-- The author's DID the member consented to; null on rows from before it was kept, filled at the next install.
ALTER TABLE "app"."plugin_installation" ADD COLUMN "author" text;
--> statement-breakpoint
GRANT SELECT (author), INSERT (author), UPDATE (author) ON app.plugin_installation TO backend;
