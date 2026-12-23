-- phase: expand
-- A visit ends only the ask it began on, and is counted before it starts (apps/api graph-due.ts). An older image writes
-- neither column and tells its visits apart by the times in `due_at` and `place`, which stay as it expects them. The
-- table is rewritten under its lock: it holds one short row per member at most.
ALTER TABLE "app"."graph_due" ADD COLUMN "version" uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."graph_due" ADD COLUMN "tries" integer DEFAULT 0 NOT NULL;
