-- phase: expand
-- Whose turn it is to write what Tap sends, so that a process that lost its turn stores nothing more. A new table: an
-- older indexer or backend works unchanged without it.
CREATE TABLE "appview"."reader_turn" (
	"channel" text PRIMARY KEY,
	"turn" bigint NOT NULL
);
--> statement-breakpoint
-- A row lock (FOR SHARE) needs UPDATE.
GRANT SELECT, INSERT, UPDATE ON appview.reader_turn TO indexer;
