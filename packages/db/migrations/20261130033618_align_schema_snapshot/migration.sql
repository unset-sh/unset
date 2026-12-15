-- phase: expand
-- Changes no table. Migrations 0006 to 0008 built the auth tables by hand, so the Drizzle schemas and the snapshots
-- Drizzle Kit compares them with disagreed with the database: timestamp for timestamptz, text for types.did and
-- types.sealed, other index and constraint names, no foreign key from auth.session.did to app.oauth_session, no
-- checks. The schemas now describe the database (src/adapters/auth/schema.ts, packages/db/src/schema.ts), and this
-- migration's snapshot.json records that state as the new baseline, so the next generated migration holds only the
-- next change. Kit's own output for this step (ALTER COLUMN ... TYPE, DROP and re-ADD of constraints and indexes the
-- database already has the right way) is deliberately not applied. schema-catalog.integration.test.ts proves the
-- database and the schemas agree.
SELECT 1;
