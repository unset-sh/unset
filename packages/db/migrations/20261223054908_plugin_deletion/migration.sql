-- phase: expand
-- What plugins stored in a member's own data server and is being deleted there, by the space's key. The row is there
-- from before the first delete until nothing is left, so a deletion that stopped is seen and finished. Personal data
-- (pseudonymous): the member's DID and which plugin; deleted with the deletion's end and with the account.
CREATE TABLE "app"."plugin_deletion" (
	"did" types.did,
	"space" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_deletion_pkey" PRIMARY KEY("did","space"),
	CONSTRAINT "plugin_deletion_space" CHECK (length("space") BETWEEN 1 AND 512)
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE, UPDATE (started_at) ON app.plugin_deletion TO backend;
