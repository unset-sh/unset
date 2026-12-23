// The rows `backend` keeps about one member, deleted when they delete their unset.sh account (modules/account
// erasure.ts). One transaction, so a failure leaves every row in place for the retry. The inbox tables are keyed by
// Better Auth's user and session ids, which this role cannot look up in `auth`, so they arrive as parameters; the chat
// account, other members' notifications naming them, the Search and AI choices, unfinished visibility changes and publications, what they ended with others, the new-member standing, plugin installations and unfinished deletions of what plugins stored, the level of their page, unset's grants on communities through them and the AppView
// index's copy of their public records are keyed by DID. The DID is then kept in app.erased_member, with the names of their plugins until what those stored is cleaned, so no read
// serves their page or pictures and people search stops listing them, until they agree to the terms again. A table added later that names a member is added here
// (member-rows.integration.test.ts lists the tables it covers against the catalog).
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { MemberRows } from "../../modules/account/erasure.ts";
import { holdingAccounts } from "./access-ended.ts";
import { recordErased } from "./erased-members.ts";
import type { Pool } from "./pool.ts";

/** The reasons about another member, whose topic shows their handle then, or their DID (wiring/graph.ts `tell`). */
const GRAPH_REASONS = [
  "follow_request",
  "friend_request",
  "follow_accepted",
  "friend_accepted",
  "follow_ended",
  "friend_ended",
  "follower_removed",
  "new_follower",
];

export function createMemberRows(pool: Pool): MemberRows {
  const db = createDb(pool);
  return {
    async forget(member) {
      await db.transaction(async (tx) => {
        // A sign-in takes the erasure off the record (erased-members.ts `returned`), and waits here for one under way.
        const onRecord = await tx.execute(sql`
          SELECT 1 FROM app.erasure_pending
           WHERE did = ${member.did} AND since = ${member.erasure}::timestamptz FOR SHARE`);
        if (onRecord.length === 0) throw new Error("erasure: not on record");
        // A notice being written for or about them, and what is being recorded between them and someone else, lands first
        // and goes with the rest (notification-store.ts, access-ended.ts).
        await tx.execute(holdingAccounts([member.did]));
        await tx.execute(sql`DELETE FROM app.notification WHERE user_id = ${member.userId}::uuid`);
        await tx.execute(
          sql`DELETE FROM app.notification_event WHERE user_id = ${member.userId}::uuid OR about = ${member.did}`,
        );
        await tx.execute(sql`DELETE FROM app.notification_account_seen WHERE user_id = ${member.userId}::uuid`);
        await tx.execute(sql`DELETE FROM app.notification_choices WHERE user_id = ${member.userId}::uuid`);
        await tx.execute(
          sql`DELETE FROM app.notification_session_seen WHERE session_id = ANY(${sql.param(member.sessionIds)}::uuid[])`,
        );
        await tx.execute(sql`DELETE FROM app.chat_account WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM app.discoverability WHERE did = ${member.did}`);
        // Someone else's removal or block of them stays until that person's own lists say it, or coming back would let
        // them in again. What only waits for the erased member's records goes.
        await tx.execute(sql`DELETE FROM app.access_ended
          WHERE actor = ${member.did} OR (other = ${member.did}
            AND (state = 'settling' OR (state = 'pending' AND action LIKE 'admit%')))`);
        await tx.execute(sql`DELETE FROM app.page_narrowing WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM app.page_unpublished WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM app.member_trust WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM app.plugin_deletion WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM app.profile_level WHERE did = ${member.did}`);
        // The erasure moved the grants it began with to those it revokes (group-grant-ends.ts). One that is here was stored
        // since: deleted now it would stay valid at its host, so nothing goes, and the next try moves it first.
        const late = await tx.execute(sql`SELECT 1 FROM app.group_grant WHERE member_did = ${member.did} LIMIT 1`);
        if (late.length > 0) throw new Error("erasure: a community grant was stored since");
        await tx.execute(sql`DELETE FROM app.notification
          WHERE reason = ANY(${sql.param(GRAPH_REASONS)}::text[])
            AND (about = ${member.did}
              -- Sent before the entry kept whom it is about.
              OR (about IS NULL AND (topic = ${member.did}
                OR topic = (SELECT handle FROM appview.account WHERE did = ${member.did}))))`);
        await tx.execute(sql`DELETE FROM appview.record WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM appview.account WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM appview.page_change WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM appview.comparison_due WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM appview.deletion WHERE did = ${member.did}`);
        await tx.execute(sql`DELETE FROM app.graph_due WHERE did = ${member.did}`);
        await recordErased(tx, member.did);
        await tx.execute(sql`DELETE FROM app.plugin_installation WHERE did = ${member.did}`);
      });
    },
  };
}
