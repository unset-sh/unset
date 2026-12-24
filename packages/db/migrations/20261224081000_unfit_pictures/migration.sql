-- phase: expand
-- The pictures of a page that no try can take out of the public repo, by file, and those of them the last try could not
-- read: the member is told that they stay, or that they are tried again.
ALTER TABLE "app"."page_unpublished" ADD COLUMN "unfit" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."page_unpublished" ADD COLUMN "unread" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
GRANT UPDATE (unfit, unread) ON app.page_unpublished TO backend;
