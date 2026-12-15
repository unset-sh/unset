-- phase: expand
-- The chat door's own data (apps/chat-door; Undefined6799/unset ADRs 0093, 0094, 0095, 0100 and 0101), in its own
-- schema under its own role, `door`, the role of the door process and of nothing else. It cannot see `app` or `auth`,
-- and backend cannot see `door`.
-- - browser: one member signed in on one browser. The browser is sha256 of the door cookie's 32 random bytes, so a
--   row is not a cookie. The chat device id is drawn by the door, unique, and never given to another row; the MAS
--   session it holds now is what Log out revokes; session_ref is the unset.sh session that signed it in (one-way, from
--   the API's ticket), kept so unset.sh's Log out can later name its rows; the storage lock key is sealed to the row
--   (sealed-columns.json). browser_member leads with did, so its index also finds a member's rows.
-- - chat_setup: the browser running an account's recovery-key setup, until when (ADR 0100).
-- - push: a browser's pushkey as its sha256, and the last count Synapse pushed for it (no message, room or sender).
-- - jti: the sign-in tickets already redeemed, kept until each could no longer pass; each burn deletes older ones, so
--   the table stays a few minutes of sign-ins and needs no index beyond its key.
-- Personal data (pseudonymous): a member's DID, chat localpart and devices per browser, to give their browser back its
-- chat device and lock key, and to show the count. Deleted at the door's Log out; a later member erasure has to delete
-- the member's door.browser rows by DID, which cascades to chat_setup and push.

-- The role, as migration 0002 makes every roster role: created when missing, then brought to its settings. Its
-- password is set by migrate from pg_door_password (roles.ts ROSTER).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'door') THEN
    CREATE ROLE door NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  ALTER ROLE door LOGIN CONNECTION LIMIT 10;
  ALTER ROLE door RESET ALL;
  ALTER ROLE door SET idle_in_transaction_session_timeout = '10s';
  ALTER ROLE door SET lock_timeout = '3s';
  ALTER ROLE door SET search_path = '';
  ALTER ROLE door SET statement_timeout = '2s';
  ALTER ROLE door SET timezone = 'UTC';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO door', current_database());
END
$$;
--> statement-breakpoint
CREATE SCHEMA door;
--> statement-breakpoint
GRANT USAGE ON SCHEMA door, types TO door;
--> statement-breakpoint
CREATE TABLE "door"."browser" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"browser_hash" bytea NOT NULL,
	"did" types.did NOT NULL,
	"localpart" text NOT NULL,
	"device_id" text NOT NULL CONSTRAINT "browser_device" UNIQUE,
	"session_id" text NOT NULL,
	"session_ref" text NOT NULL,
	"lock_key" types.sealed NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_member" UNIQUE("did","browser_hash"),
	CONSTRAINT "browser_hash_length" CHECK (octet_length("browser_hash") = 32),
	CONSTRAINT "browser_localpart_form" CHECK ("localpart" ~ '^[a-z0-9]{24}$'),
	CONSTRAINT "browser_device_form" CHECK ("device_id" ~ '^[A-Z0-9]{16}$'),
	CONSTRAINT "browser_session_form" CHECK ("session_id" ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
	CONSTRAINT "browser_session_ref_form" CHECK ("session_ref" ~ '^[A-Za-z0-9_-]{43}$')
);
--> statement-breakpoint
CREATE TABLE "door"."chat_setup" (
	"localpart" text PRIMARY KEY,
	"browser_id" uuid NOT NULL,
	"claimed_until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "door"."jti" (
	"jti" text PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "jti_form" CHECK ("jti" ~ '^[A-Za-z0-9_-]{16,64}$')
);
--> statement-breakpoint
CREATE TABLE "door"."push" (
	"browser_id" uuid PRIMARY KEY,
	"key_sha256" bytea NOT NULL CONSTRAINT "push_key" UNIQUE,
	"unread" integer,
	"at" timestamp with time zone,
	CONSTRAINT "push_key_length" CHECK (octet_length("key_sha256") = 32),
	CONSTRAINT "push_unread" CHECK ("unread" IS NULL OR "unread" >= 0)
);
--> statement-breakpoint
ALTER TABLE "door"."chat_setup" ADD CONSTRAINT "chat_setup_browser" FOREIGN KEY ("browser_id") REFERENCES "door"."browser"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "door"."push" ADD CONSTRAINT "push_browser" FOREIGN KEY ("browser_id") REFERENCES "door"."browser"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- door adds, finds and deletes a browser's rows and moves its session; it never changes whose row it is, its device
-- or its key. The claim, the pushkey and the jti are its own.
GRANT SELECT (id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key),
  INSERT (id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key),
  UPDATE (session_id, session_ref), DELETE ON door.browser TO door;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON door.chat_setup, door.push, door.jti TO door;
