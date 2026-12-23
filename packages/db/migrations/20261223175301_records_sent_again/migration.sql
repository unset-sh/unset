-- phase: expand
-- What the index needs so that a record a member deleted does not come back when an older write of it comes late: the
-- revision of the last delete in each account's repo, by which such a write is known; a mark on the record it brings,
-- which nobody is shown until its PDS was asked; and the accounts to ask about.
CREATE TABLE "appview"."comparison_due" (
	"did" types.did PRIMARY KEY,
	"due_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"version" uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "appview"."deletion" (
	"did" types.did PRIMARY KEY,
	"rev" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appview"."record" ADD COLUMN "unconfirmed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- query: src/libs/postgres/comparison-due.ts:claim
-- why: speed
CREATE INDEX "comparison_due_at" ON "appview"."comparison_due" ("due_at");
--> statement-breakpoint
-- query: src/libs/postgres/comparison-due.ts:claim
-- why: speed
CREATE INDEX "record_unconfirmed" ON "appview"."record" ("did") WHERE "unconfirmed";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON appview.comparison_due TO indexer;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON appview.deletion TO indexer;
--> statement-breakpoint
-- The API does what the indexer notes here, and erasing an account deletes its row.
GRANT SELECT, UPDATE (due_at, attempts), DELETE ON appview.comparison_due TO backend;
--> statement-breakpoint
-- backend erases a member's row, and learns from it whether a PDS is too far behind to answer for a page.
GRANT SELECT, DELETE ON appview.deletion TO backend;
--> statement-breakpoint
-- Holds an account until the transaction ends, alone: two writes of its records, a comparison and an erasure never meet
-- (LockNamespace.memberRows). `indexer` may not take this lock itself (20261223175001_lock_rights); it gets it here, for
-- one account by its DID and nothing else.
CREATE FUNCTION appview.hold_records(who text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(13, pg_catalog.hashtext(who));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION appview.hold_records(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION appview.hold_records(text) TO indexer;
--> statement-breakpoint
-- What the PDS of `who` has at a record that waits to be confirmed: `cid_there`, its CID, or NULL when the PDS said that
-- there is none. The same CID shows the record ('shown'), none deletes it ('removed'), and another one leaves it unseen
-- ('changed'), since what the member has there now may be for fewer people. NULL when it did nothing: the record is not
-- marked, or Tap has sent one again since `asked`, the version of the account's row in comparison_due when the PDS was
-- asked. `repo_rev` is the revision the repo was at as the PDS was asked, from which on the record is known to be gone
-- when there is none. An answer counts only with a valid one (atproto.com/specs/tid) that is not from before the record;
-- and one from before the account's last delete shows nothing. Nor does it delete the main page: without one the page
-- would read as public. Security definer, as the owner, since `backend` cannot write the index. It changes no record that is not
-- marked. Whether the PDS was asked it cannot tell: that it was, and what it said, is the caller's word.
-- The account is locked first, as every write of its records does (LockNamespace.memberRows).
CREATE FUNCTION appview.settle_unconfirmed(who text, asked uuid, of_collection text, at_rkey text, at_rev text, repo_rev text, cid_there text)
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
  UPDATE appview.record r SET unconfirmed = false
   WHERE r.did = who AND r.collection = of_collection AND r.rkey = at_rkey;
  RETURN 'shown';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION appview.settle_unconfirmed(text, uuid, text, text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION appview.settle_unconfirmed(text, uuid, text, text, text, text, text) TO backend, indexer;
