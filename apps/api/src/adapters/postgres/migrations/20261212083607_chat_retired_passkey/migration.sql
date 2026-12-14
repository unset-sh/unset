-- phase: expand
-- Older passkeys keep opening old messages after a new recovery key (Alex 2026-12-12):
-- - door.retired_passkey: what a new recovery key used to delete from door.passkey, now moved here: each passkey's
--   wrapped old recovery key, its public key and counter. It no longer signs in; an assertion over a retired challenge
--   gives the page that passkey's old wrapped keys, which only its PRF output opens. The door still cannot open one.
-- - door.retired_challenge: the one challenge a signed-in browser opens retired passkeys with, for five minutes, apart
--   from door.passkey_challenge so drawing it never counts as a fresh sign-in.
-- Personal data (pseudonymous): which chat localpart had which passkeys. Deleted with the member's message history,
-- with that passkey from Security settings, and at erasure.
CREATE TABLE "door"."retired_challenge" (
	"browser_id" uuid PRIMARY KEY,
	"challenge" bytea NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "retired_challenge_length" CHECK (octet_length("challenge") = 32)
);
--> statement-breakpoint
CREATE TABLE "door"."retired_passkey" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"credential_id" text NOT NULL,
	"localpart" text NOT NULL,
	"rp" text NOT NULL,
	"public_key" bytea,
	"sign_count" bigint NOT NULL,
	"wrapped_key" bytea NOT NULL,
	"retired_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retired_passkey_credential_form" CHECK ("credential_id" ~ '^[A-Za-z0-9_-]+$' AND length("credential_id") BETWEEN 16 AND 1366),
	CONSTRAINT "retired_passkey_localpart_form" CHECK ("localpart" ~ '^[a-z0-9]{24}$'),
	CONSTRAINT "retired_passkey_sign_count" CHECK ("sign_count" >= 0),
	CONSTRAINT "retired_passkey_wrapped_length" CHECK (octet_length("wrapped_key") BETWEEN 29 AND 1024),
	CONSTRAINT "retired_passkey_rp" CHECK ("rp" IN ('door', 'web') AND ("rp" = 'door') = ("public_key" IS NOT NULL))
);
--> statement-breakpoint
-- query: ../chat-door/src/store.ts:findRetired
-- why: speed
CREATE INDEX "retired_passkey_member" ON "door"."retired_passkey" ("localpart","credential_id");--> statement-breakpoint
ALTER TABLE "door"."retired_challenge" ADD CONSTRAINT "retired_challenge_browser" FOREIGN KEY ("browser_id") REFERENCES "door"."browser"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- door moves a member's passkeys here, finds them, moves a counter forward and deletes them; it never rewrites whose
-- one is or its keys. A challenge is its own.
GRANT SELECT (id, credential_id, localpart, rp, public_key, sign_count, wrapped_key, retired_at),
  INSERT (credential_id, localpart, rp, public_key, sign_count, wrapped_key),
  UPDATE (sign_count), DELETE ON door.retired_passkey TO door;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON door.retired_challenge TO door;
