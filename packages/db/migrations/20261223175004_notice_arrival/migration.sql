-- phase: expand
-- A notice can be stored long after what it tells of. How far a member has seen their inbox goes by when a notice was
-- stored, so a late one is new. For those already there both times are the same. The release before leaves the column to
-- its default, and marks by the time a notice tells of, which is never the later of the two.
ALTER TABLE "app"."notification" ADD COLUMN "arrived_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
UPDATE app.notification SET arrived_at = created_at;
--> statement-breakpoint
ALTER TABLE "app"."notification" ALTER COLUMN "arrived_at" SET DEFAULT clock_timestamp();
--> statement-breakpoint
-- Read only: the database says when a notice arrived.
GRANT SELECT (arrived_at) ON app.notification TO backend;
