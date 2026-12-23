-- phase: expand
-- Whether a sign-in may store its grant for `who`: their account is there, and they did not ask to delete it. Asked in
-- the statement that stores it. As app.hold_account does, it takes the member's lock, shared, until the transaction
-- ends, and reads what is committed after its wait. That one cannot answer this: someone back after a deletion counts
-- as gone there until they agree to the terms, and has to sign in to agree.
CREATE FUNCTION app.admits_sign_in(who text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(13, pg_catalog.hashtext(who));
    RETURN EXISTS (SELECT 1 FROM auth.account a WHERE a."providerId" = 'atproto' AND a."accountId" = who)
      AND NOT EXISTS (SELECT 1 FROM app.erasure_pending p WHERE p.did = who AND p.kind = 'deletion');
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.admits_sign_in(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.admits_sign_in(text) TO backend;
