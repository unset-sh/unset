-- phase: expand
-- When the last pass that has every account compared with its PDS began and ended, and since when another is wanted, so
-- that passes keep apart whichever copy of the API does them. A new table: an older API works unchanged without it.
CREATE TABLE "appview"."comparison_pass" (
	"pass" text PRIMARY KEY,
	"wanted_at" timestamp with time zone,
	"began_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"corrected" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON appview.comparison_pass TO indexer;
