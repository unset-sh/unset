-- phase: expand
-- The start of a member's own deletion signs them out everywhere, in the same transaction: every session and every
-- agent's tokens and consents go with the write of the erasure's record, so whichever process dies next, nobody acts as
-- the member again. An abandoned sign-up is not deleted by its member, who may still come back, so it keeps its session.
-- Security definer, as the owner: `backend` writes the record and cannot see `auth`.
CREATE FUNCTION app.end_access_of_deleted() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  gone uuid;
BEGIN
  SELECT a."userId" INTO gone FROM auth.account a WHERE a."providerId" = 'atproto' AND a."accountId" = NEW.did;
  IF gone IS NULL THEN
    RETURN NULL;
  END IF;
  -- What a browser has seen is kept by its session's id, which nothing names once the session is gone.
  DELETE FROM app.notification_session_seen
   WHERE session_id IN (SELECT s.id FROM auth."session" s WHERE s."userId" = gone);
  DELETE FROM auth."oauthAccessToken" WHERE "userId" = gone;
  DELETE FROM auth."oauthRefreshToken" WHERE "userId" = gone;
  DELETE FROM auth."oauthConsent" WHERE "userId" = gone;
  DELETE FROM auth."session" WHERE "userId" = gone;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.end_access_of_deleted() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER deletion_started AFTER INSERT OR UPDATE OF kind ON app.erasure_pending
  FOR EACH ROW WHEN (NEW.kind = 'deletion') EXECUTE FUNCTION app.end_access_of_deleted();
