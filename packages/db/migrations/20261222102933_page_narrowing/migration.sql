-- phase: expand
-- Changes to fewer people (domains/page/narrowing.ts). Personal data: the DID, a card's key, the level asked for and,
-- while the change is unfinished, the CID of the public version it started from; never a card's content. A finished one
-- keeps a repo revision instead, up to which the index's versions stay hidden. The row goes when the card is opened to
-- everyone again, and with the account. An older image never reads it, so it neither honours nor clears a row.
CREATE TABLE "app"."page_narrowing" (
	"did" types.did,
	"card" text,
	"level" text NOT NULL,
	"own_level" text,
	"with_page" boolean DEFAULT false NOT NULL,
	"version" uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"state" text DEFAULT 'moving' NOT NULL,
	"source_cid" text,
	"rev" text,
	"due_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "page_narrowing_key" PRIMARY KEY("did","card"),
	CONSTRAINT "page_narrowing_state" CHECK ("state" IN ('moving', 'settling', 'conflict', 'finished')),
	CONSTRAINT "page_narrowing_card" CHECK (length("card") <= 512)
);
--> statement-breakpoint
-- query: src/libs/postgres/page-narrowings.ts:wake
-- why: speed
CREATE INDEX "page_narrowing_due" ON "app"."page_narrowing" ("due_at") WHERE "state" IN ('moving', 'settling');
--> statement-breakpoint
-- backend records a change, moves it along, spaces out its retries and deletes it; it never rewrites whose it is.
GRANT SELECT, INSERT, DELETE,
  UPDATE (level, own_level, with_page, version, state, source_cid, rev, due_at, attempts)
  ON app.page_narrowing TO backend;
