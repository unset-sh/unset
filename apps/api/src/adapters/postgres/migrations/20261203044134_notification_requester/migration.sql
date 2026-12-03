-- phase: expand
-- The session whose action sent a notice (a chat key reset): it neither sees nor dismisses it for its first day.
ALTER TABLE "app"."notification" ADD COLUMN "requester_session_id" uuid;
GRANT SELECT (requester_session_id), INSERT (requester_session_id) ON app.notification TO backend;
