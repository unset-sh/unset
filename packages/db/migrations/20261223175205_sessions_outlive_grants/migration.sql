-- phase: contract
-- A browser stays signed in when the member's AT Protocol grant ends: whatever needs their data server asks them to
-- reconnect. So a session no longer goes with the grant's row. What ends one says so itself: signing out, its end, the
-- hourly pass, the start of a deletion (app.end_access_of_deleted) and the erasure (apps/api libs/auth/user-erasure.ts).
-- A release from before those did so relies on this key to sign browsers out, and must not run on this schema.
ALTER TABLE "auth"."session" DROP CONSTRAINT "session_did_fkey";
