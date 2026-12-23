-- phase: expand
-- Members who deleted their account, for what Tap keeps of their repo: whether it was told to remove it, and to follow
-- it again once they are back. `backend` writes the row with the deletion, the reader of Tap's channel does the rest. A
-- new table: an older indexer or backend works unchanged without it, and the reader adds the row for one that did.
CREATE TABLE "appview"."left_repo" (
	"did" types.did PRIMARY KEY,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"left_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_at" timestamp with time zone
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON appview.left_repo TO indexer;
--> statement-breakpoint
GRANT SELECT (did), INSERT (did), UPDATE (removed_at, left_at, added_at) ON appview.left_repo TO backend;
