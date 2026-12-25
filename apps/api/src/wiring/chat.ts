// The chat routes: setup, keys and the door's questions, the notices a member gets about their chat, and the names
// and counts chat shows. The accounts and homeserver they use come from wiring/chat-accounts.ts.
import { createChatUnlock } from "../libs/auth/chat-unlock.ts";
import { createLiveSessions } from "../libs/auth/live-sessions.ts";
import { namesIn } from "../libs/atproto/public-profile.ts";
import { createChatCount, createDoorPasskeys } from "../libs/chat-door/index.ts";
import { createDoorAskReader, doorKeys } from "../libs/chat-server/index.ts";
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import {
  createChatHistoryMarks,
  createChatKeyResets,
  createChatSetups,
  createDoorPasskeyFlags,
} from "../libs/postgres/chat-account-store.ts";
import { createChatJtiStore } from "../libs/postgres/chat-jti-store.ts";
import { createChatNotice } from "../domains/chat/notice.ts";
import { areFriends } from "../modules/graph/friendships.ts";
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
    tell: createChatNotice({
      memberUser,
      insert: (userId, notification) => notificationStore.insert(userId, notification, undefined),
      provenEmail: memberEmail,
      ...(sendMail === undefined
        ? {}
        : {
            email: (to, notice, topic) =>
              sendMail(chatNoticeMail(to, notice, topic, config.WEB_ORIGIN), AbortSignal.timeout(10_000)),
          }),
      emailFailed: (reason) => log.warn("chat.notice_mail_failed", { reason }),
      now: Date.now,
    }),
    ...(chatServer && ticketSigner ? { sign: ticketSigner, server: chatServer } : {}),
    ...(deleteChatMedia ? { deleteMedia: deleteChatMedia } : {}),
    friends: (one, other) => areFriends(graph.side, one, other),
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
      const names = namesIn(await publicProfiles.read(did));
      if (names === undefined) return null;
      const { displayName } = names;
      const handle = names.handle === "handle.invalid" ? undefined : names.handle;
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
