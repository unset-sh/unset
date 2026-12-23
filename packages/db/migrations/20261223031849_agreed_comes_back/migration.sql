-- phase: expand
-- A member who deleted their account and signs up again stays deleted to everyone else until they agree to the terms:
-- app.erased_member keeps their DID over the sign-in, and goes in the transaction that records the agreement.
-- `come_back` also closes their page until its level is read again, since any level read before is from before the
-- deletion, and gives whoever was being let in a new version, so none of them is let in after it. An abandoned sign-up
-- that agrees after all leaves the queue here too. A deletion the member asked for that is still on record stands.
CREATE FUNCTION app.come_back(who text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Alone with the member's rows (apps/api libs/postgres/lock.ts `memberRows`), as the sweep is when it queues them: it
  -- either sees this agreement, or has queued them by now and is undone here.
  PERFORM pg_catalog.pg_advisory_xact_lock(13, pg_catalog.hashtext(who));
  DELETE FROM app.erasure_pending WHERE did = who AND kind = 'abandoned';
  IF EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = who) THEN
    RETURN;
  END IF;
  DELETE FROM app.erased_member WHERE did = who;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO app.page_narrowing (did, card, level, state, due_at)
  VALUES (who, '/ended', 'public', 'finished', pg_catalog.now())
  ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid();
  INSERT INTO app.profile_level (did, visibility, verified, read_at)
  VALUES (who, 'owner-only', false, pg_catalog.clock_timestamp())
  ON CONFLICT (did) DO UPDATE
    SET visibility = excluded.visibility, verified = excluded.verified, read_at = excluded.read_at;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.come_back(text) FROM PUBLIC;
--> statement-breakpoint
-- Security definer, as the owner: `backend_auth` records the agreement and cannot see `app`.
CREATE FUNCTION app.agreed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.come_back(a."accountId") FROM auth.account a WHERE a."userId" = NEW.id AND a."providerId" = 'atproto';
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agreed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER agreed AFTER UPDATE OF "legalAcceptedAt" ON auth."user"
  FOR EACH ROW WHEN (NEW."legalAcceptedAt" IS NOT NULL) EXECUTE FUNCTION app.agreed();
--> statement-breakpoint
-- Whether a sign-up is abandoned as things are now: no agreement to the terms, and no sign-in for 30 days
-- (modules/account/erasure.ts ABANDONED_AFTER). `backend` asks as it queues one, with the member's rows to itself; it
-- cannot see `auth`, and does not choose the time, which would tell it when someone last signed in.
CREATE FUNCTION app.sign_up_abandoned(who text) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.account a JOIN auth."user" u ON u.id = a."userId"
     WHERE a."providerId" = 'atproto' AND a."accountId" = who
       AND u."legalAcceptedAt" IS NULL AND a."updatedAt" < pg_catalog.now() - interval '30 days')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sign_up_abandoned(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sign_up_abandoned(text) TO backend;
--> statement-breakpoint
-- An account erased a second time before its member agreed: `backend` moves the time, which says whose stored values the
-- hourly plugin clean-up looks at again.
GRANT UPDATE (erased_at) ON app.erased_member TO backend;
