-- phase: expand
-- The pictures of a page that no try can take out of the public repo, by file: the member is told that they stay.
ALTER TABLE "app"."page_unpublished" ADD COLUMN "unfit" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
GRANT UPDATE (unfit) ON app.page_unpublished TO backend;
