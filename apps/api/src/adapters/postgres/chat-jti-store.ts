// The door's lookup jtis (migration chat_jti), as `backend`: a jti is accepted once. The insert decides, so two
// requests with one envelope cannot both pass; the delete drops rows whose envelope can no longer pass anyway.
import type { BurnJti } from "../../domains/chat/door-ask.ts";
import type { Pool } from "./pool.ts";

export function createChatJtiStore(pool: Pool): BurnJti {
  return async (jti, exp) => {
    await pool`DELETE FROM app.chat_jti WHERE expires_at < now() - interval '1 minute'`;
    const inserted = await pool<{ jti: string }[]>`
      INSERT INTO app.chat_jti (jti, expires_at) VALUES (${jti}, to_timestamp(${exp}::bigint))
      ON CONFLICT (jti) DO NOTHING RETURNING jti`;
    return inserted.length === 1;
  };
}
