-- phase: expand
-- What a sign-in may store when it comes late: its browser can have started another sign-in or signed out, its session
-- can have ended, and its account can have been deleted, each on another copy of the API.
--
-- When a member asked for their deletion, for the sign-ins under way at that moment: one started before it makes no
-- account after it (apps/api libs/auth/sign-in-attempts.ts). Kept in Better Auth's verification table under a hash of
-- the DID, and for an hour: a started sign-in lives for ten minutes. Written with the start of the deletion itself.
CREATE FUNCTION app.note_deletion_asked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  noted text := 'deletion-asked:'
    || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(NEW.did, 'UTF8')), 'hex');
BEGIN
  DELETE FROM auth.verification WHERE identifier = noted;
  INSERT INTO auth.verification (identifier, value, "expiresAt")
  VALUES (noted, NEW.since::text, NEW.since + interval '1 hour');
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.note_deletion_asked() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER deletion_asked AFTER INSERT OR UPDATE OF kind ON app.erasure_pending
  FOR EACH ROW WHEN (NEW.kind = 'deletion') EXECUTE FUNCTION app.note_deletion_asked();
--> statement-breakpoint
-- Whether a sign-in may store its grant for `who`, asked in the statement that stores it: `attempt` still is the open
-- sign-in of `browser` and made `session`, or has no name and the browser has started none since; that session is live,
-- which a deletion since has ended; and what app.admits_sign_in asks. A start, a sign-out and the admission of a sign-in
-- take the browser's lock (16, `signInAttempts`) for a short transaction, so each comes wholly before this or waits for
-- it; the session's row is held the same way. The order is the browser's lock, the member's, then the session: a
-- deletion takes the member's and then ends the sessions.
CREATE FUNCTION app.admits_grant(who text, browser text, attempt text, session uuid)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    open jsonb;
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(16, pg_catalog.hashtext(browser));
    SELECT v.value::jsonb INTO open FROM auth.verification v WHERE v.identifier = browser AND v."expiresAt" > now();
    IF open ->> 'attempt' IS DISTINCT FROM attempt
      OR (attempt IS NOT NULL AND open ->> 'session' IS DISTINCT FROM session::text) THEN
      RETURN false;
    END IF;
    IF NOT app.admits_sign_in(who) THEN
      RETURN false;
    END IF;
    PERFORM 1 FROM auth."session" s WHERE s.id = session AND s."expiresAt" > now() FOR KEY SHARE;
    RETURN FOUND;
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.admits_grant(text, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.admits_grant(text, text, text, uuid) TO backend;
