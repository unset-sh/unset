-- phase: expand
-- Access a member took back and whose records may still say otherwise, and access being given whose list is not checked
-- yet (apps/api domains/graph/ended.ts). Personal data: the DIDs of the member whose act or list it is and of the person
-- it is about, what it is and when. It stands until the records agree, so normally seconds, and longer while a member's
-- server is away. It goes with the account of either. An older image neither writes nor honours a row.
CREATE TABLE "app"."access_ended" (
	"actor" types.did,
	"other" types.did,
	"action" text,
	"version" uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempt" text,
	"record" text,
	CONSTRAINT "access_ended_key" PRIMARY KEY("actor","other","action"),
	CONSTRAINT "access_ended_action" CHECK ("action" IN ('remove_chosen', 'remove_follower', 'unfollow', 'end_friendship', 'block', 'admit_followers', 'admit_friends', 'admit_chosen')),
	CONSTRAINT "access_ended_record" CHECK (length("record") <= 512),
	CONSTRAINT "access_ended_state" CHECK ("state" IN ('pending', 'settling', 'conflict', 'stale')),
	CONSTRAINT "access_ended_attempt" CHECK (length("attempt") <= 128)
);
--> statement-breakpoint
-- query: src/libs/postgres/access-ended.ts:of
-- why: speed
CREATE INDEX "access_ended_other" ON "app"."access_ended" ("other","actor");
--> statement-breakpoint
-- backend records an ask or an admission, moves it along and deletes it; it never rewrites whom it is about.
GRANT SELECT, INSERT, DELETE, UPDATE (version, asked_at, state, attempt, record) ON app.access_ended TO backend;
