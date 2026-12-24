-- phase: expand
-- What proves that a version of a page or card is the one its member wants, after a repo was put back to an earlier state
-- (apps/api shared/documents/narrowing.ts `isCurrent`): since which revision the index has had it without a break, and
-- whether Tap saw it being written then. And who has signed in and not agreed to the terms.
ALTER TABLE "appview"."record" ADD COLUMN "since_rev" text;
--> statement-breakpoint
ALTER TABLE "appview"."record" ADD COLUMN "seen_live" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Nothing says how the records here got their revision, so none was seen being written. They are here from now on.
UPDATE appview.record SET since_rev = rev WHERE NOT unconfirmed;
--> statement-breakpoint
-- A page that was closed once and is shown at another level by now stays at that one: until today a finished change did not
-- follow it. A page that names no level is public, and one with a level nobody knows is its owner's alone, as the API reads
-- them. A card that was closed and is public again is hidden until its member says who sees it.
UPDATE app.page_narrowing n SET level = CASE
    WHEN NOT r.value ? 'visibility' THEN 'public'
    WHEN r.value->>'visibility' IN ('public', 'signed-in', 'followers', 'friends', 'chosen', 'only-me') THEN r.value->>'visibility'
    ELSE 'owner-only' END
  FROM appview.record r
 WHERE n.card = '' AND n.state = 'finished' AND r.did = n.did AND r.collection = 'sh.unset.actor.page' AND r.rkey = 'self'
   AND NOT r.unconfirmed AND r.rev > n.rev;
--> statement-breakpoint
-- As 20261223175301_records_sent_again made it, but that a record its PDS confirms is known to be there from the revision
-- the PDS was at, and not from the one it was sent again with: it may have been deleted in between.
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
  UPDATE appview.record r SET unconfirmed = false, since_rev = repo_rev, seen_live = false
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
