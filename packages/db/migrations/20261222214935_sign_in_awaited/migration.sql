-- phase: expand
-- That a try found a page to need only its member's sign-in (apps/api page-changes.ts), so that the health answer leaves
-- out those pages and no other. Pages that wait already are counted until their next try, at most six hours later.
ALTER TABLE "appview"."page_change" ADD COLUMN "sign_in_awaited" timestamp with time zone;