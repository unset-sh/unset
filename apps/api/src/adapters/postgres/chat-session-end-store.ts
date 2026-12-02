// The ended unset.sh sessions waiting for the door (migration chat_session_end), as `backend`: the trigger on
// auth.session adds them; this reads them and deletes each one the door confirmed.
import type { SessionEndQueue } from "../../domains/chat/session-end.ts";
import type { Pool } from "./pool.ts";

export function createChatSessionEndStore(pool: Pool): SessionEndQueue {
  return {
    async pending(limit) {
      const rows: { session_id: string }[] = await pool`
        SELECT session_id FROM app.chat_session_end ORDER BY queued_at LIMIT ${limit}`;
      return rows.map((row) => row.session_id);
    },
    async done(sessionId) {
      await pool`DELETE FROM app.chat_session_end WHERE session_id = ${sessionId}`;
    },
  };
}
