-- phase: expand
-- Log out of unset.sh ends that browser's chat devices (private chat design, goals). The door keeps each chat
-- browser's session_ref, sha256 of the unset.sh session id (apps/api domains/chat/ticket.ts `sessionRef`); this table
-- holds the unset.sh sessions that ended until the door confirms it ended their chat devices (`end_sessions`). A
-- trigger on auth.session fills it in the same transaction as every delete: sign-out, Devices, Better Auth dropping
-- an expired row, the session sweep and the cascades from auth.user and app.oauth_session. The API sends each one at
-- once and again from the hourly session sweep, and deletes the row when the door answers. Personal data
-- (pseudonymous): an ended session's id, kept only until the door has ended its chat devices.
CREATE TABLE "app"."chat_session_end" (
	"session_id" uuid PRIMARY KEY,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Security definer, as the owner: backend_auth deletes sessions but cannot see `app`. An empty search_path and
-- qualified names, so the caller's path cannot redirect the insert.
CREATE FUNCTION app.queue_chat_session_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO app.chat_session_end (session_id) VALUES (OLD.id) ON CONFLICT (session_id) DO NOTHING;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.queue_chat_session_end() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER session_ended AFTER DELETE ON auth."session"
  FOR EACH ROW EXECUTE FUNCTION app.queue_chat_session_end();
--> statement-breakpoint
-- backend reads the queue and deletes what the door confirmed; only the trigger adds to it.
GRANT SELECT (session_id, queued_at), DELETE ON app.chat_session_end TO backend;
