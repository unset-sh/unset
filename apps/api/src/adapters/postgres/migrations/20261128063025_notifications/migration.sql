-- phase: expand
-- The notification inbox (Undefined6799/unset@8139537, ADR 0079 and 0081). One row per thing a member is told,
-- keyed by Better Auth's user id. No foreign key to auth.user: the backend role cannot see the auth schema, so a
-- later erasure of a member has to delete these rows itself. No text a person typed is stored. A sign-in alert is
-- older_sessions_only and is written with the new session's start time, so that browser cannot see or clear it.
-- seen_at marks a sign-in alert seen everywhere once a browser that may see it has shown it. Ordinary entries use
-- the account and session marks below. The API's 30-day sweep deletes the rows; these marks are not a devices list.
CREATE TABLE "app"."notification" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"topic" text,
	"dedupe_key" text,
	"older_sessions_only" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	CONSTRAINT "notification_reason" CHECK ("reason" IN ('sign_in')),
	CONSTRAINT "notification_topic" CHECK ("topic" IS NULL OR length("topic") BETWEEN 1 AND 64),
	CONSTRAINT "notification_dedupe_key" CHECK ("dedupe_key" IS NULL OR length("dedupe_key") BETWEEN 1 AND 128)
);
--> statement-breakpoint
CREATE TABLE "app"."notification_account_seen" (
	"user_id" uuid PRIMARY KEY,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."notification_session_seen" (
	"session_id" uuid PRIMARY KEY,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
-- query: src/adapters/postgres/notification-store.ts
-- why: unique
CREATE UNIQUE INDEX "notification_user_dedupe" ON "app"."notification" ("user_id","dedupe_key");
--> statement-breakpoint
-- query: src/adapters/postgres/notification-store.ts
-- why: speed
CREATE INDEX "notification_user_created" ON "app"."notification" ("user_id","created_at" DESC NULLS LAST);

-- backend reads and writes the inbox. Column lists, so a later column is not granted by default.
GRANT SELECT (id, user_id, reason, topic, dedupe_key, older_sessions_only, created_at, seen_at),
  INSERT (user_id, reason, topic, dedupe_key, older_sessions_only, created_at),
  UPDATE (seen_at) ON app.notification TO backend;
GRANT DELETE ON app.notification TO backend;
GRANT SELECT (user_id, seen_at), INSERT (user_id, seen_at), UPDATE (seen_at) ON app.notification_account_seen TO backend;
GRANT DELETE ON app.notification_account_seen TO backend;
GRANT SELECT (session_id, seen_at), INSERT (session_id, seen_at), UPDATE (seen_at) ON app.notification_session_seen TO backend;
GRANT DELETE ON app.notification_session_seen TO backend;
