-- phase: expand
-- unset's OAuth grant on a community through one member (docs/protocol/community.md): the token set and DPoP key
-- @atproto/oauth-client keeps for it, sealed to its row (sealed-columns.json) as app.oauth_session's are.
CREATE TABLE "app"."group_grant" (
	"key" text PRIMARY KEY,
	"group_did" types.did NOT NULL,
	"member_did" types.did NOT NULL,
	"sealed" types.sealed NOT NULL,
	"client_kid" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "group_grant_key" CHECK ("key" = "group_did" || ' ' || "member_did")
);
--> statement-breakpoint
-- query: src/adapters/postgres/group-grants.ts:groupsOf
-- why: speed
CREATE INDEX "group_grant_member" ON "app"."group_grant" ("member_did");--> statement-breakpoint
GRANT SELECT (key, group_did, member_did, sealed, client_kid, updated_at),
  INSERT (key, group_did, member_did, sealed, client_kid, updated_at),
  UPDATE (sealed, client_kid, updated_at) ON app.group_grant TO backend;--> statement-breakpoint
GRANT DELETE ON app.group_grant TO backend;
