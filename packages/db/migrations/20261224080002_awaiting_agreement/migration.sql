-- phase: expand
-- Who has signed in and not agreed to the terms, so that the permission decision reads them as a visitor until they do
-- (apps/api libs/postgres/authorizer.ts). `backend` cannot see `auth`; this view runs with migrator's rights and tells it
-- the DIDs alone.
CREATE VIEW "app"."awaiting_agreement" AS (
  SELECT a."accountId" AS did FROM auth.account a JOIN auth."user" u ON u.id = a."userId"
   WHERE a."providerId" = 'atproto' AND u."legalAcceptedAt" IS NULL);
--> statement-breakpoint
GRANT SELECT ON app.awaiting_agreement TO backend;
