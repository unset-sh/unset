-- phase: expand
-- Where the graph worker's last visit stopped in the member's inbox, so a restart goes on from there (apps/api graph-due.ts).
ALTER TABLE "app"."graph_due" ADD COLUMN "place" text;
