-- phase: expand
-- How many evidence packages still wait for a moderator over 7 days after they were kept: no police notification and
-- no dismissal. The evidence sweep warns with the count; nothing is destroyed by age (Alex, 2026-12-09: a package never
-- notified goes only when a moderator dismisses it). A count only, so `backend` still reads nothing of a package.
CREATE FUNCTION evidence.stale_count() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT pg_catalog.count(*)::integer FROM evidence.package
     WHERE notified_at IS NULL AND created_at <= pg_catalog.now() - interval '7 days';
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION evidence.stale_count() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION evidence.stale_count() TO backend;
