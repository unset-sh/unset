// What `backend` keeps about one member, read for their data export (domains/account/export.ts): the same tables
// erasure deletes (member-rows.ts), less the AppView's copy of their public records, which their PDS holds.
import type { AppHeld } from "../../domains/account/export.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Pool } from "./pool.ts";

type Notification = AppHeld["notifications"][number];
type Search = {
  search_engines: boolean;
  ai_search: boolean;
  search_title: string | null;
  search_description: string | null;
  updated_at: Date;
};

export function createMemberExport(pool: Pool) {
  return async (userId: string, did: Did): Promise<AppHeld> => {
    const [notifications, search, trust, chat, groups, ended] = await Promise.all([
      pool`
        SELECT reason, topic, text, plugin, created_at AS "createdAt", seen_at AS "seenAt"
          FROM app.notification WHERE user_id = ${userId}::uuid ORDER BY created_at DESC` as Promise<Notification[]>,
      pool`
        SELECT search_engines, ai_search, search_title, search_description, updated_at
          FROM app.discoverability WHERE did = ${did}` as Promise<Search[]>,
      pool`SELECT state, lifts_at AS "liftsAt" FROM app.member_trust WHERE did = ${did}` as Promise<
        { state: string; liftsAt: Date }[]
      >,
      pool`
        SELECT state, chat_setup AS setup, history_deleted_at AS "historyDeletedAt", key_reset_at AS "keyResetAt"
          FROM app.chat_account WHERE did = ${did}` as Promise<
        { state: string; setup: string; historyDeletedAt: Date | null; keyResetAt: Date | null }[]
      >,
      pool`
        SELECT group_did AS "group", updated_at AS since
          FROM app.group_grant WHERE member_did = ${did} ORDER BY group_did` as Promise<{ group: Did; since: Date }[]>,
      // Only what the member asked for: what others ended with them is not theirs to know.
      pool`
        SELECT action AS "ended", other AS "with", asked_at AS "askedAt"
          FROM app.access_ended WHERE actor = ${did} AND action NOT LIKE 'admit%' ORDER BY asked_at` as Promise<
        AppHeld["removals"]
      >,
    ]);
    const [choices] = search;
    return {
      notifications,
      searchAndAi:
        choices === undefined
          ? null
          : {
              searchEngines: choices.search_engines,
              aiSearch: choices.ai_search,
              searchTitle: choices.search_title,
              searchDescription: choices.search_description,
              updatedAt: choices.updated_at,
            },
      newMemberLimits: trust[0] ?? null,
      chat: chat[0] ?? null,
      communities: groups,
      removals: ended,
    };
  };
}
