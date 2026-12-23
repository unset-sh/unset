-- phase: expand
-- The OAuth values as JWE compact tokens (RFC 7516), beside `sealed`, which stays for the releases before: they read the
-- mark this release leaves there as sealed with a key they lack, and keep the row (apps/api jwe-row.ts). The check holds
-- the form only: a `dir` token has an empty second part, a 96-bit IV and a 128-bit tag.
CREATE DOMAIN types.jwe AS text
  CHECK (VALUE ~ '^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$');
--> statement-breakpoint
ALTER TABLE "app"."group_grant" ADD COLUMN "jwe" types.jwe;--> statement-breakpoint
ALTER TABLE "app"."oauth_session" ADD COLUMN "jwe" types.jwe;--> statement-breakpoint
ALTER TABLE "app"."oauth_state" ADD COLUMN "jwe" types.jwe;
--> statement-breakpoint
GRANT SELECT (jwe), INSERT (jwe), UPDATE (jwe) ON app.oauth_state TO backend;
--> statement-breakpoint
GRANT SELECT (jwe), INSERT (jwe), UPDATE (jwe) ON app.oauth_session TO backend;
--> statement-breakpoint
GRANT SELECT (jwe), INSERT (jwe), UPDATE (jwe) ON app.group_grant TO backend;
--> statement-breakpoint
-- What a deletion leaves to revoke, kept for a day: a row has one of the two, and only `jwe` is written from here on.
ALTER TABLE "app"."group_grant_end" ALTER COLUMN "sealed" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."group_grant_end" ADD COLUMN "jwe" types.jwe;
--> statement-breakpoint
GRANT UPDATE (jwe) ON app.group_grant_end TO backend;
--> statement-breakpoint
-- Grants a new sign-in took the place of, each until the member's server has ended it (apps/api replaced-grants.ts).
-- Personal data: the member's DID and their old token set, sealed to its own row (sealed-columns.json). It goes once the
-- server ended the grant, with the member's grant at sign-out or erasure, and after seven days whatever the server says.
CREATE TABLE "app"."replaced_grant" (
	"id" uuid PRIMARY KEY,
	"did" types.did NOT NULL,
	"jwe" types.jwe NOT NULL,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- backend writes a row with the sign-in, ends it, and changes the seal alone when a key is retired.
GRANT SELECT, INSERT, DELETE ON app.replaced_grant TO backend;
--> statement-breakpoint
GRANT UPDATE (jwe) ON app.replaced_grant TO backend;
