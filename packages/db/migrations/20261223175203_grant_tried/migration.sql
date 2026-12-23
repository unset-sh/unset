-- phase: expand
-- When the hourly cleanup last tried to end a grant or asked its server about it, so that a process that starts anew goes
-- on with the ones longest without a try (apps/api libs/auth/session-sweep.ts). It goes with the row.
ALTER TABLE "app"."oauth_session" ADD COLUMN "tried_at" timestamp with time zone;
--> statement-breakpoint
GRANT SELECT (tried_at), INSERT (tried_at), UPDATE (tried_at) ON app.oauth_session TO backend;
