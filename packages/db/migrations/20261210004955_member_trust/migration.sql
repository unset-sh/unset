-- phase: expand
-- A member's standing as a new account (domains/trust): limited for seven days after they joined unless two ways lift
-- it early, held by a report, restricted by a moderator, or lifted. Only this state is kept, never the ways (a passkey,
-- history elsewhere, a friend, a filled page) that decide it; they are looked at again on each review. Keyed by DID with
-- no member table to cascade from, so erasure deletes the row (adapters/postgres/member-rows.ts). No index beyond the
-- key: every read and write names one member.
CREATE TABLE "app"."member_trust" (
	"did" types.did PRIMARY KEY,
	"state" text NOT NULL,
	"lifts_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_trust_state" CHECK ("state" IN ('limited', 'held', 'restricted', 'lifted'))
);

--> statement-breakpoint
-- backend makes a member's row on first sight, updates it on each review, and deletes it on erasure.
GRANT SELECT (did, state, lifts_at, checked_at, updated_at),
  INSERT (did, state, lifts_at, checked_at, updated_at),
  UPDATE (state, lifts_at, checked_at, updated_at) ON app.member_trust TO backend;
GRANT DELETE ON app.member_trust TO backend;
