-- phase: expand
-- What proves that a version of a page or card is the one its member wants, after a repo was put back to an earlier state
-- (apps/api shared/documents/narrowing.ts `isCurrent`): since which revision the index has had it without a break, and
-- whether Tap saw it being written then. And who has signed in and not agreed to the terms.
-- An API or indexer from before this writes another version without these two, and would leave the proof of the one before
-- on it. So none may run beside this or after it: `unset.sh/schema` (deploy/services/unset/kubernetes.yaml) has deploy.sh
-- stop them first and refuses to go back, and deploy/environments/staging/README.md says how it is done by hand.
ALTER TABLE "appview"."record" ADD COLUMN "since_rev" text;
--> statement-breakpoint
ALTER TABLE "appview"."record" ADD COLUMN "seen_live" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Nothing says how the records here got their revision, so none was seen being written. They are here from now on.
UPDATE appview.record SET since_rev = rev WHERE NOT unconfirmed;
--> statement-breakpoint
-- A later revision does not say that a member wanted what is there: what was closed or deleted here stays so. The page job
-- looks at each that is there again, and asks its member once.
INSERT INTO appview.page_change (did)
  SELECT DISTINCT n.did FROM app.page_narrowing n JOIN appview.record r ON r.did = n.did
   WHERE n.state = 'finished' AND r.rev > n.rev
     AND ((r.collection = 'sh.unset.card' AND r.rkey = n.card)
       OR (r.collection = 'sh.unset.actor.page' AND r.rkey = 'self' AND n.card = ''))
  ON CONFLICT (did) DO UPDATE SET due_at = now(), version = pg_catalog.gen_random_uuid();
--> statement-breakpoint
-- As 20261223175301_records_sent_again made it, but that a record its PDS confirms is known to be there from the revision
-- the PDS was at, and not from the one it was sent again with: it may have been deleted in between. Its own revision is
-- that one too, so that nothing from in between replaces or deletes it when it comes late.
CREATE OR REPLACE FUNCTION appview.settle_unconfirmed(who text, asked uuid, of_collection text, at_rkey text, at_rev text, repo_rev text, cid_there text)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  held text;
  behind boolean;
BEGIN
  IF (repo_rev ~ '^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$' AND repo_rev >= at_rev) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(13, pg_catalog.hashtext(who));
  SELECT r.cid INTO held FROM appview.record r
   WHERE r.did = who AND r.collection = of_collection AND r.rkey = at_rkey AND r.rev = at_rev AND r.unconfirmed;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM appview.comparison_due d WHERE d.did = who AND d.version = asked;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT EXISTS (SELECT 1 FROM appview.deletion d WHERE d.did = who AND d.rev > repo_rev) INTO behind;
  IF behind AND (cid_there IS NOT NULL OR (of_collection = 'sh.unset.actor.page' AND at_rkey = 'self')) THEN RETURN NULL; END IF;
  IF cid_there IS NULL THEN
    DELETE FROM appview.record r WHERE r.did = who AND r.collection = of_collection AND r.rkey = at_rkey;
    INSERT INTO appview.deletion AS d (did, rev) VALUES (who, repo_rev)
      ON CONFLICT (did) DO UPDATE SET rev = GREATEST(d.rev, EXCLUDED.rev);
    RETURN 'removed';
  END IF;
  IF held <> cid_there THEN RETURN 'changed'; END IF;
  UPDATE appview.record r SET unconfirmed = false, rev = repo_rev, since_rev = repo_rev, seen_live = false
   WHERE r.did = who AND r.collection = of_collection AND r.rkey = at_rkey;
  RETURN 'shown';
END
$$;
--> statement-breakpoint
-- Who the permission decision reads as a visitor until they agree (apps/api libs/postgres/authorizer.ts). `backend` cannot
-- see `auth`; this view runs with migrator's rights and tells it the DIDs alone.
CREATE VIEW "app"."awaiting_agreement" AS (
  SELECT a."accountId" AS did FROM auth.account a JOIN auth."user" u ON u.id = a."userId"
   WHERE a."providerId" = 'atproto' AND u."legalAcceptedAt" IS NULL);
--> statement-breakpoint
GRANT SELECT ON app.awaiting_agreement TO backend;
