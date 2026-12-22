-- phase: expand
-- Since when a queued page has gone unread, so a new change to it does not start its day again (apps/api page-sync.ts).
ALTER TABLE "appview"."page_change" ADD COLUMN "unread_since" timestamp with time zone;
