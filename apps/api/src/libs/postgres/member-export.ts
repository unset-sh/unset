// What `backend` keeps about one member, read for their data export (modules/account/export.ts): the same tables
// erasure deletes (member-rows.ts), less the AppView's copy of their public records, which their PDS holds.
import { createDb } from "@unset-sh/db";
import {
  accessEnded,
  chatAccount,
  discoverability,
  groupGrant,
  memberTrust,
  notification,
  notificationEvent,
} from "@unset-sh/db/schema";
import { and, desc, eq, notLike, sql } from "drizzle-orm";
import type { AppHeld } from "../../modules/account/export.ts";
import type { Did } from "../../shared/identity/index.ts";
import { createNotificationChoices } from "./notification-choices.ts";
import type { Pool } from "./pool.ts";

/** Only what the member asked for: what others ended with them is not theirs to know. */
const asked = (did: Did) => and(eq(accessEnded.actor, did), notLike(accessEnded.action, "admit%"));

export function createMemberExport(pool: Pool) {
  const db = createDb(pool);
  return async (userId: string, did: Did): Promise<AppHeld> => {
    const [notifications, notificationEvents, held, search, trust, chat, groups, removals] = await Promise.all([
      db
        .select({
          reason: notification.reason,
          topic: notification.topic,
          text: notification.text,
          plugin: notification.plugin,
          createdAt: notification.createdAt,
          seenAt: notification.seenAt,
        })
        .from(notification)
        .where(eq(notification.userId, userId))
        .orderBy(desc(notification.createdAt)),
      db
        .select({ reason: notificationEvent.reason, handledAt: notificationEvent.handledAt })
        .from(notificationEvent)
        .where(eq(notificationEvent.userId, userId))
        .orderBy(desc(notificationEvent.handledAt)),
      createNotificationChoices(pool).of(userId),
      db
        .select({
          searchEngines: discoverability.searchEngines,
          aiSearch: discoverability.aiSearch,
          searchTitle: discoverability.searchTitle,
          searchDescription: discoverability.searchDescription,
          updatedAt: discoverability.updatedAt,
        })
        .from(discoverability)
        .where(eq(discoverability.did, did)),
      db
        .select({ state: memberTrust.state, liftsAt: memberTrust.liftsAt })
        .from(memberTrust)
        .where(eq(memberTrust.did, did)),
      db
        .select({
          state: chatAccount.state,
          setup: chatAccount.chatSetup,
          historyDeletedAt: chatAccount.historyDeletedAt,
          keyResetAt: chatAccount.keyResetAt,
        })
        .from(chatAccount)
        .where(eq(chatAccount.did, did)),
      db
        .select({ group: sql<Did>`${groupGrant.groupDid}`, since: groupGrant.updatedAt })
        .from(groupGrant)
        .where(eq(groupGrant.memberDid, did))
        .orderBy(groupGrant.groupDid),
      db
        .select({ ended: accessEnded.action, with: sql<Did>`${accessEnded.other}`, askedAt: accessEnded.askedAt })
        .from(accessEnded)
        .where(asked(did))
        .orderBy(accessEnded.askedAt),
    ]);
    return {
      notifications,
      notificationEvents,
      notificationSettings: [...new Set([...(held.settings?.keys() ?? []), ...held.muted])].map((sender) => ({
        sender,
        show: !held.muted.includes(sender) && held.settings?.get(sender)?.show !== false,
        badge: held.settings?.get(sender)?.badge !== false,
      })),
      searchAndAi: search[0] ?? null,
      newMemberLimits: trust[0] ?? null,
      chat: chat[0] ?? null,
      communities: groups,
      removals,
    };
  };
}
