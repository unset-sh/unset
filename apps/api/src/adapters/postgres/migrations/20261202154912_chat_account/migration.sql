-- phase: expand
-- A member's chat account (Undefined6799/unset ADRs 0010 and 0093). The localpart is the
-- Matrix user's opaque name: 24 random lower-case letters and digits, drawn once and never derived from the DID or
-- handle, so a Synapse key query cannot confirm who has chat. Keyed by DID, as app.oauth_session is: the contact lookup
-- arrives by DID and backend cannot read auth.user. The first chat ticket inserts the row as pending and moves it to
-- ready once chat-admin has created the account; locked and deleted follow the unset.sh account. A later member
-- erasure has to delete this row itself. Personal data (pseudonymous): purpose, finding a member's chat account.
CREATE TABLE "app"."chat_account" (
	"did" types.did PRIMARY KEY,
	"localpart" text NOT NULL CONSTRAINT "chat_account_localpart" UNIQUE,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_account_localpart_form" CHECK ("localpart" ~ '^[a-z0-9]{24}$'),
	CONSTRAINT "chat_account_state" CHECK ("state" IN ('pending', 'ready', 'locked', 'deleted'))
);

-- backend draws the row, reads it, and moves its state. Column lists, so a later column is not granted by default.
GRANT SELECT (did, localpart, state), INSERT (did, localpart), UPDATE (state) ON app.chat_account TO backend;
