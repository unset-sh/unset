-- phase: expand
-- The chat passkey unlock (private chat, Alex 2026-12-02): a member's unset.cc passkeys, which the door checks at
-- sign-in, each with the member's recovery key wrapped by the browser under that passkey's PRF output.
-- - door.passkey: credential id, COSE public key and signature counter, and the wrapped key (null for a passkey
--   without PRF). The door cannot open a wrapped key: the PRF output never leaves the browser. A passkey is found by its
--   id; only a reset finds a member's by localpart, with no index (the door's file is outside the lint's reach).
-- - door.passkey_challenge: the one registration challenge a browser holds, drawn at its sign-in, for 15 minutes.
-- - app.chat_account.door_passkey: what the door last told the API (POST /chat-door/passkeys), which lets the
--   member's tickets skip the unset.sh step-up because the door then asks for the chat passkey.
-- Personal data (pseudonymous): which chat localpart has which passkeys. Deleted when the member's setup makes a new
-- recovery key; a later member erasure has to delete door.passkey by localpart.
CREATE TABLE "door"."passkey" (
	"credential_id" text PRIMARY KEY,
	"localpart" text NOT NULL,
	"public_key" bytea NOT NULL,
	"sign_count" bigint NOT NULL,
	"wrapped_key" bytea,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "passkey_credential_form" CHECK ("credential_id" ~ '^[A-Za-z0-9_-]+$' AND length("credential_id") BETWEEN 16 AND 1366),
	CONSTRAINT "passkey_localpart_form" CHECK ("localpart" ~ '^[a-z0-9]{24}$'),
	CONSTRAINT "passkey_sign_count" CHECK ("sign_count" >= 0),
	CONSTRAINT "passkey_wrapped_length" CHECK (octet_length("wrapped_key") BETWEEN 29 AND 1024)
);
--> statement-breakpoint
CREATE TABLE "door"."passkey_challenge" (
	"browser_id" uuid PRIMARY KEY,
	"challenge" bytea NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "passkey_challenge_length" CHECK (octet_length("challenge") = 32)
);
--> statement-breakpoint
ALTER TABLE "app"."chat_account" ADD COLUMN "door_passkey" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "door"."passkey_challenge" ADD CONSTRAINT "passkey_challenge_browser" FOREIGN KEY ("browser_id") REFERENCES "door"."browser"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- door adds and finds a member's passkeys, moves a counter forward and deletes them; it never rewrites whose a passkey
-- is, its key or its wrapped key. A challenge is its own.
GRANT SELECT (credential_id, localpart, public_key, sign_count, wrapped_key),
  INSERT (credential_id, localpart, public_key, sign_count, wrapped_key),
  UPDATE (sign_count), DELETE ON door.passkey TO door;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON door.passkey_challenge TO door;
--> statement-breakpoint
GRANT SELECT (door_passkey), UPDATE (door_passkey) ON app.chat_account TO backend;
