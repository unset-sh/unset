-- phase: expand
-- One answer to "is this account erased, or being erased", for reads and for writes. Runs with migrator's rights, so a
-- role that asks needs no right on the tables or in schema `auth`. Holds nothing new about anyone.
CREATE VIEW "app"."account_leaving" AS (
  SELECT did, 'gone' AS state FROM app.erased_member
  UNION ALL
  SELECT p.did, 'going' FROM app.erasure_pending p
   WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = p.did));
--> statement-breakpoint
GRANT SELECT ON app.account_leaving TO backend;
--> statement-breakpoint
-- What a write that names a member asks in its own statement: 'here', 'going' or 'gone'. It takes the member's lock,
-- shared, until the transaction ends; an erasure takes the same one alone (apps/api libs/postgres/lock.ts `memberRows`).
-- VOLATILE, so what it reads after its wait is what is committed by then, where the statement itself still sees the
-- database as it began (https://www.postgresql.org/docs/18/xfunc-volatility.html). With `as_user` it answers 'gone' for
-- a user the account no longer belongs to: someone who deleted it and signed up again is another user.
CREATE FUNCTION app.hold_account(who text, as_user uuid DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(13, pg_catalog.hashtext(who));
    IF as_user IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM auth.account a
       WHERE a."providerId" = 'atproto' AND a."accountId" = who AND a."userId" = as_user
    ) THEN
      RETURN 'gone';
    END IF;
    RETURN coalesce((SELECT l.state FROM app.account_leaving l WHERE l.did = who), 'here');
  END;
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.hold_account(text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.hold_account(text, uuid) TO backend, indexer;
--> statement-breakpoint
-- The same for a row kept by Better Auth's user id: 'gone' once the user is deleted.
CREATE FUNCTION app.hold_user(who uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    owner_did text;
  BEGIN
    SELECT a."accountId" INTO owner_did FROM auth.account a WHERE a."userId" = who AND a."providerId" = 'atproto';
    IF owner_did IS NULL THEN
      RETURN 'gone';
    END IF;
    RETURN app.hold_account(owner_did, who);
  END;
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.hold_user(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.hold_user(uuid) TO backend;
