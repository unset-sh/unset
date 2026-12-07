-- phase: expand
-- Communities' accounts on unset's PDS (docs/protocol/community.md). unset is each account's only writer, so it keeps
-- the account's password, sealed to its row (sealed-columns.json). No personal data: the DID is the community's.
CREATE TABLE "app"."community_account" (
	"did" types.did PRIMARY KEY,
	"password" types.sealed NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
-- backend founds a community and reads its account to act as it.
GRANT SELECT (did, password, created_at), INSERT (did, password) ON app.community_account TO backend;
