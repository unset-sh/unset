-- phase: expand
CREATE TABLE "appview"."page_change" (
	"did" types.did PRIMARY KEY,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON appview.page_change TO indexer;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON appview.page_change TO backend;
