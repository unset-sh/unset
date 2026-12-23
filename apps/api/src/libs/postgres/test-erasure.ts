// Test support: a member's rows erased as an account deletion does it: it goes on record first, and off it once done.
import type { ErasedMember } from "../../modules/account/contracts.ts";
import { createMemberRows } from "./member-rows.ts";
import type { Pool } from "./pool.ts";

export async function eraseRows(pool: Pool, member: Pick<ErasedMember, "did"> & Partial<ErasedMember>): Promise<void> {
  const [begun] = (await pool`
    INSERT INTO app.erasure_pending (did, next_at) VALUES (${member.did}, now() + interval '15 minutes')
    ON CONFLICT (did) DO UPDATE SET next_at = excluded.next_at RETURNING since::text AS id`) as { id: string }[];
  const rows = createMemberRows(pool);
  const all = { userId: crypto.randomUUID(), sessionIds: [], ...member, erasure: String(begun?.id) };
  // What moving them to those it revokes does (group-grant-ends.ts).
  const endGrants = () => pool`DELETE FROM app.group_grant WHERE member_did = ${member.did}`;
  await endGrants();
  // One stored meanwhile stops a try; the next one moves it too.
  await rows.forget(all).catch(async (error: unknown) => {
    if (!String(error).includes("community grant")) throw error;
    await endGrants();
    await rows.forget(all);
  });
  await pool`DELETE FROM app.erasure_pending WHERE did = ${member.did}`;
}
