-- phase: expand
-- Grants a new sign-in took the place of, each until the member's server has ended it (apps/api replaced-grants.ts).
-- Personal data: the member's DID and their old token set, sealed to its own row (sealed-columns.json). It goes once the
-- server ended the grant, with the member's grant at sign-out or erasure, and after seven days whatever the server says.
CREATE TABLE "app"."replaced_grant" (
	"id" uuid PRIMARY KEY,
	"did" types.did NOT NULL,
	"sealed" types.sealed NOT NULL,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- backend writes a row with the sign-in, ends it, and changes the seal alone when a key is retired.
GRANT SELECT, INSERT, DELETE ON app.replaced_grant TO backend;
--> statement-breakpoint
GRANT UPDATE (sealed) ON app.replaced_grant TO backend;
