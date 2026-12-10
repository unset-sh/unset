-- phase: expand
CREATE TABLE "app"."graph_due" (
	"did" types.did PRIMARY KEY,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON app.graph_due TO backend;
