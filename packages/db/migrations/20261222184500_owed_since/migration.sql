-- phase: expand
-- Since when a page or a member's follows and friends are owed work, which a failed try leaves as it is, so that the API's
-- health answer can say how long the oldest has waited (apps/api page-changes.ts, graph-due.ts). An older image leaves the
-- time a row was made. `now()` is one value for the rows there are, so neither table is rewritten.
ALTER TABLE "appview"."page_change" ADD COLUMN "owed_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."graph_due" ADD COLUMN "owed_since" timestamp with time zone DEFAULT now() NOT NULL;
