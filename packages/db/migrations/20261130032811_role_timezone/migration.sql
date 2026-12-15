-- phase: expand
-- Pin every runtime role's session time zone to UTC. Migration 0002 sets the other session settings but not this one,
-- so a session took the cluster's `timezone`. The auth pool reads its timestamptz columns through a codec that
-- ignores the offset in the text (drizzle-orm 1.0.0-rc.6 node-postgres), which is right only while the session is UTC.
-- Roles are cluster-global, as in 0002, so this is idempotent. Only a new session sees it; the connection also asks
-- for UTC itself (src/adapters/auth/database.ts), so the pin does not rest on this file alone.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['backend', 'backend_auth']
  LOOP
    EXECUTE format('ALTER ROLE %I SET timezone = %L', r, 'UTC');
  END LOOP;
END
$$;
