-- phase: expand
-- What the permission decision reads from Postgres (apps/api libs/postgres/authorizer.ts) besides app.erased_member and
-- app.plugin_installation, which it already holds. Personal data: a member's DID and the level they chose for their
-- page, both public in their own page record; purpose, keeping a page to the people it is for; deleted with the account.
CREATE TABLE "app"."profile_level" (
	"did" types.did PRIMARY KEY,
	"visibility" text NOT NULL,
	"verified" boolean NOT NULL,
	"not_before" timestamp with time zone DEFAULT '-infinity' NOT NULL,
	CONSTRAINT "profile_level_visibility" CHECK ("visibility" IN ('public', 'signed-in', 'owner-only'))
);
--> statement-breakpoint
-- backend records, replaces and deletes a level, and reads it to decide. No other role reads it.
GRANT SELECT, INSERT, UPDATE (visibility, verified, not_before) ON app.profile_level TO backend;
--> statement-breakpoint
GRANT DELETE ON app.profile_level TO backend;
--> statement-breakpoint
-- Runs with migrator's rights, so backend sees the DIDs without any right in schema `auth`. SELECT only: a view this
-- simple would pass writes on to auth.account if a role were granted them.
CREATE VIEW "app"."member" AS (SELECT "accountId" AS did FROM auth.account WHERE "providerId" = 'atproto');
--> statement-breakpoint
GRANT SELECT ON app.member TO backend;
--> statement-breakpoint
-- Members from before this migration: the level their page record says in the AppView's index, read as
-- domains/page/visibility.ts `readVisibility` and `authzLevel` do (no level is public, an unknown one the owner's
-- alone). The index can be behind the record, so each is unverified, which keeps the page to its owner until a sign-in
-- or page sync reads the record. So does no row, for a member whose page is not indexed.
INSERT INTO app.profile_level (did, visibility, verified)
SELECT r.did,
  CASE
    WHEN NOT (r.value ? 'visibility') THEN 'public'
    WHEN r.value->>'visibility' IN ('public', 'signed-in') THEN r.value->>'visibility'
    ELSE 'owner-only'
  END,
  false
FROM appview.record r
JOIN app.member m ON m.did = r.did
WHERE r.collection = 'sh.unset.actor.page' AND r.rkey = 'self'
  AND NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = r.did);
