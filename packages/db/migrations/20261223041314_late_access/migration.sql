-- phase: expand
-- Nothing that gives access to an account is written once its member's deletion is on record: a request that asked for
-- its session before may write after. The write takes the member's lock, shared, until its transaction ends, and the
-- start of a deletion takes the same one alone (apps/api libs/postgres/lock.ts `memberRows`). So a row lands first and
-- goes with it (`end_access_of_deleted`; passkeys and authenticator apps with the user), or is refused here. Once the
-- user is gone, the foreign keys refuse it. An abandoned sign-up may still come back, so it is refused nothing.
-- Security definer, as the owner: `backend_auth` writes these and cannot see `app`.
CREATE FUNCTION app.refuse_access_of_deleted() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_did text;
BEGIN
  SELECT a."accountId" INTO owner_did FROM auth.account a
   WHERE a."userId" = NEW."userId" AND a."providerId" = 'atproto';
  IF owner_did IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(13, pg_catalog.hashtext(owner_did));
  -- Its own statement, so it sees what was committed during the wait.
  IF EXISTS (SELECT 1 FROM app.erasure_pending p WHERE p.did = owner_did AND p.kind = 'deletion') THEN
    RAISE EXCEPTION 'the account is being deleted' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.refuse_access_of_deleted() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER not_while_deleted BEFORE INSERT ON auth."session"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_access_of_deleted();
--> statement-breakpoint
CREATE TRIGGER not_while_deleted BEFORE INSERT ON auth."passkey"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_access_of_deleted();
--> statement-breakpoint
CREATE TRIGGER not_while_deleted BEFORE INSERT ON auth."twoFactor"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_access_of_deleted();
--> statement-breakpoint
CREATE TRIGGER not_while_deleted BEFORE INSERT ON auth."oauthConsent"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_access_of_deleted();
--> statement-breakpoint
CREATE TRIGGER not_while_deleted BEFORE INSERT ON auth."oauthRefreshToken"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_access_of_deleted();
--> statement-breakpoint
CREATE TRIGGER not_while_deleted BEFORE INSERT ON auth."oauthAccessToken"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_access_of_deleted();
