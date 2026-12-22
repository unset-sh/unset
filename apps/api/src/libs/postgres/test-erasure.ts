// Test support: a member's rows erased as an account deletion does it: it goes on record first, and off it once done.
import type { ErasedMember } from "../../domains/account/erasure.ts";
import { createMemberRows } from "./member-rows.ts";
import type { Pool } from "./pool.ts";

export async function eraseRows(pool: Pool, member: Pick<ErasedMember, "did"> & Partial<ErasedMember>): Promise<void> {
  await pool`
    INSERT INTO app.erasure_pending (did, next_at) VALUES (${member.did}, now() + interval '15 minutes')
    ON CONFLICT (did) DO NOTHING`;
  await createMemberRows(pool).forget({ userId: crypto.randomUUID(), sessionIds: [], ...member });
  await pool`DELETE FROM app.erasure_pending WHERE did = ${member.did}`;
}
