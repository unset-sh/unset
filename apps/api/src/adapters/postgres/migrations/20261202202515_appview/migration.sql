-- phase: expand
-- The AppView's index (apps/indexer), in schema appview under its own role, `indexer`, the role of the indexer process
-- and of nothing else. It cannot see `app`, `auth` or `door`; backend reads appview and cannot write it.
-- - record: members' public sh.unset records as Tap delivered them, at the newest repo revision seen. Derived from the
--   members' repos, never authoritative: the table can be emptied and filled again from Tap.
-- - account: each indexed account's handle and whether its host still serves it.
-- Personal data: only what members published in their public repos, plus their DID and handle. A record deleted on the
-- PDS is deleted here when Tap delivers the delete; an account that is taken down or deleted is hidden by `active`.

-- The role, as migration 0002 makes every roster role: created when missing, then brought to its settings. Its
-- password is set by migrate from pg_indexer_password (roles.ts ROSTER).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'indexer') THEN
    CREATE ROLE indexer NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  ALTER ROLE indexer LOGIN CONNECTION LIMIT 10;
  ALTER ROLE indexer RESET ALL;
  ALTER ROLE indexer SET idle_in_transaction_session_timeout = '10s';
  ALTER ROLE indexer SET lock_timeout = '3s';
  ALTER ROLE indexer SET search_path = '';
  ALTER ROLE indexer SET statement_timeout = '5s';
  ALTER ROLE indexer SET timezone = 'UTC';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO indexer', current_database());
END
$$;
--> statement-breakpoint
CREATE SCHEMA appview;
--> statement-breakpoint
GRANT USAGE ON SCHEMA appview, types TO indexer;
--> statement-breakpoint
GRANT USAGE ON SCHEMA appview TO backend;
--> statement-breakpoint
CREATE TABLE "appview"."account" (
	"did" types.did PRIMARY KEY,
	"handle" text,
	"active" boolean NOT NULL,
	"status" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "appview"."record" (
	"did" types.did,
	"collection" text,
	"rkey" text,
	"cid" text NOT NULL,
	"rev" text NOT NULL,
	"value" jsonb NOT NULL,
	"indexed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_key" PRIMARY KEY("did","collection","rkey")
);

--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON appview.record, appview.account TO indexer;
--> statement-breakpoint
GRANT SELECT ON appview.record, appview.account TO backend;
