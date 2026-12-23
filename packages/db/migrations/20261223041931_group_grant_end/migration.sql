-- phase: expand
-- What is left to revoke of the community grants of members who deleted their account, sealed to its row, for 24 hours
-- at most. Nothing outside the seal says whose it was or where it opens. Only `backend` reads it, to revoke them
-- (apps/api libs/postgres/group-grant-ends.ts); it changes the seal when values move to a new key (`seal:rewrap`).
CREATE TABLE "app"."group_grant_end" (
	"id" uuid PRIMARY KEY,
	"sealed" types.sealed NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
-- query: src/libs/postgres/group-grant-ends.ts:createGroupGrantEnds
-- why: speed
CREATE INDEX "group_grant_end_next_at" ON "app"."group_grant_end" ("next_at");
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE, UPDATE (sealed, next_at, attempts) ON app.group_grant_end TO backend;
