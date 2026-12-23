-- phase: expand
-- How far the pass that has every account compared with its PDS has come, so that one cut off is gone on with. A new
-- table: an older indexer or backend works unchanged without it.
CREATE TABLE "appview"."comparison" (
	"pass" text PRIMARY KEY,
	"did" types.did NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON appview.comparison TO indexer;
