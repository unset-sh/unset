// The chat routes: setup, keys and the door's questions, the notices a member gets about their chat, and the names
// and counts chat shows. The accounts and homeserver they use come from wiring/chat-accounts.ts.
import { createChatUnlock } from "../adapters/auth/chat-unlock.ts";
import { createLiveSessions } from "../adapters/auth/live-sessions.ts";
import { createChatCount, createDoorPasskeys } from "../adapters/chat-door/index.ts";
import { createDoorAskReader, doorKeys } from "../adapters/chat-server/index.ts";
import { guardedFetch, internalPolicy } from "../adapters/egress/index.ts";
import {
  createChatHistoryMarks,
  createChatKeyResets,
  createChatSetups,
  createDoorPasskeyFlags,
} from "../adapters/postgres/chat-account-store.ts";
import { createChatJtiStore } from "../adapters/postgres/chat-jti-store.ts";
import { notify } from "../domains/notifications/notifications.ts";
import { chatNoticeMail } from "../modules/chat/notices.ts";
import { createChat } from "../modules/chat/service.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { AuthWiring } from "./auth.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import type { GraphWiring } from "./graph.ts";
import type { Stores } from "./stores.ts";

export async function wireChat(
  stores: Stores,
  chatWiring: ChatAccounts,
  { graph }: GraphWiring,
  { sessions, passkeys, sendMail }: AuthWiring,
) {
  const { config, log, pool, guard, authDatabase, memberUser, memberEmail, notificationStore, publicProfiles } = stores;
  const { chatAccounts, chatServer, ticketSigner, doorCount, doorFetch, deleteChatMedia, chatBlocks } = chatWiring;
  const doorKey = config.CHAT_DOOR_PUBLIC_KEY;
  const chat = createChat({
    viewerOf: (headers) => sessions.viewer(headers),
    stepUp: passkeys.stepUp,
    takeChatReset: (headers, state) => passkeys.takeChatReset(headers, state),
    accounts: chatAccounts,
    // The inbox, and the security email when mail is configured. Only an address proven a day before: one a stolen
    // session just added would carry the only warning to the thief.
    tell: async (did, reason, topic, requesterSessionId) => {
      const userId = await memberUser(did);
      if (userId === null) return;
      const notice = {
        reason,
        topic,
        ...(requesterSessionId === undefined ? {} : { requesterSessionId }),
      };
      const told = await notify({ insert: (n) => notificationStore.insert(userId, n, undefined) }, notice);
      if (!told.ok) throw new Error(`notification.${reason}_refused`);
      const dayAgo = new Date(Date.now() - 86_400_000);
      const to = sendMail === undefined ? null : await memberEmail(userId, dayAgo);
      if (sendMail === undefined || to === null) return;
      const sent = await sendMail(chatNoticeMail(to, reason, topic, config.WEB_ORIGIN), AbortSignal.timeout(10_000));
      if (sent !== "sent") log.warn("chat.notice_mail_failed", { reason });
    },
    ...(chatServer && ticketSigner ? { sign: ticketSigner, server: chatServer } : {}),
    ...(deleteChatMedia ? { deleteMedia: deleteChatMedia } : {}),
    friends: async (one, other) => {
      const sides = await Promise.all([graph.side(one, other, "friend"), graph.side(other, one, "friend")]);
      return sides.every((side) => side.ok && side.value === "accepted");
    },
    syncBlocks: warnOnFailure(log, "chat.block_sync_failed", async (did) => {
      const hidden = await graph.hidden(did);
      if (hidden.ok) await chatBlocks.sync(did, hidden.value.blocked);
    }),
    ...(doorKey
      ? {
          doorAsk: {
            read: createDoorAskReader({
              keys: await doorKeys(doorKey),
              burn: createChatJtiStore(pool),
            }),
            liveSessions: createLiveSessions(authDatabase),
          },
          doorPasskeys: createDoorPasskeyFlags(pool),
          ...(config.CHAT_ORIGIN
            ? {
                unsetPasskeys: createChatUnlock(authDatabase, {
                  chatOrigin: new URL(config.CHAT_ORIGIN).origin,
                  rpId: new URL(config.WEB_ORIGIN).hostname,
                }),
              }
            : {}),
          setups: createChatSetups(pool),
          historyMarks: createChatHistoryMarks(pool),
          keyResets: createChatKeyResets(pool),
          spaceCopies: chatWiring.chatKeyCopies,
          // A list can hold many credential ids, so it gets more room than the count's 1 KiB.
          ...(doorCount && ticketSigner
            ? {
                doorPasskeyList: createDoorPasskeys({
                  origin: doorCount,
                  sign: ticketSigner,
                  fetch: guardedFetch(guard, internalPolicy("chat-door", [doorCount]), {
                    timeoutMs: 2_000,
                    maxBytes: 64 * 1024,
                    accept: ["application/json"],
                  }),
                }),
              }
            : {}),
        }
      : {}),
    // A chat partner's name is their public one: the display name, else a handle that verifies.
    name: async (did) => {
      const read = await publicProfiles.read(did);
      if (!read.ok) return null;
      const { displayName } = read.profile;
      const handle = read.profile.handle === "handle.invalid" ? undefined : read.profile.handle;
      const name = displayName ?? handle;
      if (name === undefined) return null;
      return {
        name,
        ...(handle === undefined ? {} : { handle }),
        official: config.OFFICIAL_ACCOUNTS.includes(did),
      };
    },
    count:
      doorCount === undefined || doorFetch === undefined || ticketSigner === undefined
        ? () => Promise.resolve(null)
        : createChatCount({
            origin: doorCount,
            fetch: doorFetch,
            sign: ticketSigner,
          }),
  });
  return { routes: { chat } };
}
