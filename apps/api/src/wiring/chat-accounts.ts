// Chat's accounts and homeserver: the homeserver and both keys are configured together or not at all (config.ts); the
// door's count is signed with the ticket key, and without its URL or that key, or past 300 ms (libs/chat-door), it
// is null. Sign-up, the graph and erasure use these before the chat routes are built (wiring/chat.ts).
import { createChatKeyCopies } from "../libs/atproto/pds/space-repo.ts";
import { createEndDoorSessions, createEraseAtDoor } from "../libs/chat-door/index.ts";
import { createChatServer, createTicketSigner, ERASE_KID, importSigningKey } from "../libs/chat-server/index.ts";
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import { createMediaBucket } from "../libs/media-bucket/index.ts";
import { createChatAccountStore } from "../libs/postgres/chat-account-store.ts";
import { createChatSessionEndStore } from "../libs/postgres/chat-session-end-store.ts";
import { LockNamespace, type LockPool, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { type ChatServer, createChatAccountMaker, createChatBlocks } from "../domains/chat/account.ts";
import { createChatAccountLifecycle } from "../domains/chat/lifecycle.ts";
import { createDeleteChatMedia } from "../domains/chat/media.ts";
import { createSessionEnds } from "../domains/chat/session-end.ts";
import type { Stores } from "./stores.ts";

/**
 * `server`'s `ignore`, one change at a time for each member, across every replica. The ignore list is one account-data
 * value that Matrix replaces whole, with no compare-and-swap: two blocks changed at once would each write back the list
 * they read, and one would be lost. A lock not taken in time is a failed change, which the caller repeats. `may` is asked
 * under that lock, so whatever made it say no a moment later comes after this change, not before it.
 */
export const ignoringInTurn =
  (server: Pick<ChatServer, "ignore">, on: LockPool): ChatServer["ignore"] =>
  (localpart, others, ignored, may) =>
    withAdvisoryLock(on, LockNamespace.chatIgnore, localpart, async () => {
      if (may !== undefined && !(await may())) return false;
      return server.ignore(localpart, others, ignored);
    }).catch(() => false);

export async function wireChatAccounts({ config, log, pool, chatLockPool, guard, pdsCall }: Stores) {
  const { CHAT_SERVER_URL: chatServerUrl, CHAT_TICKET_SIGNING_KEY: ticketKey } = config;
  const doorCount = config.CHAT_DOOR_COUNT_URL === undefined ? undefined : new URL(config.CHAT_DOOR_COUNT_URL).origin;
  const doorFetch =
    doorCount === undefined
      ? undefined
      : guardedFetch(guard, internalPolicy("chat-door", [doorCount]), {
          timeoutMs: 2_000,
          maxBytes: 1024,
          accept: ["application/json"],
        });
  const ticketSigner = ticketKey ? createTicketSigner(await importSigningKey(ticketKey)) : undefined;
  const chatServerOrigin = chatServerUrl === undefined ? undefined : new URL(chatServerUrl).origin;
  // The homeserver's client API, signed in by the API's own server tickets (libs/chat-server). Deactivating an
  // account is signed with the separate erase key (kid `erase`, Synapse's chat_erase_public_key); without it,
  // deactivate is false and account deletion stops before anything else for a member with chat
  // (domains/account/erasure.ts).
  const eraseSigner = config.CHAT_ERASE_SIGNING_KEY
    ? createTicketSigner(await importSigningKey(config.CHAT_ERASE_SIGNING_KEY), ERASE_KID)
    : undefined;
  const chatServerClient =
    chatServerOrigin && ticketSigner
      ? createChatServer({
          origin: chatServerOrigin,
          fetch: guardedFetch(
            guard,
            {
              ...internalPolicy("chat-server", [chatServerOrigin]),
              deletes: true,
            },
            {
              timeoutMs: 5_000,
              maxBytes: 64 * 1024,
              accept: ["application/json"],
            },
          ),
          sign: ticketSigner,
          ...(eraseSigner ? { signErase: eraseSigner } : {}),
        })
      : undefined;
  const chatServer =
    chatServerClient === undefined
      ? undefined
      : {
          ...chatServerClient,
          ignore: ignoringInTurn(chatServerClient, { pool: chatLockPool, log }),
        };
  const sessionEndStore = createChatSessionEndStore(pool);
  // Without the door's URL and the ticket key there is nothing to end the queued sessions on: rows older than
  // SESSION_END_KEEP_MS go in the hourly sweep (wiring/housekeeping.ts), so a stack without chat keeps no unbounded
  // list of ended sessions, and one whose door is only briefly misconfigured still sends what it queued meanwhile.
  const sessionEnds =
    doorCount && doorFetch && ticketSigner
      ? createSessionEnds(
          sessionEndStore,
          createEndDoorSessions({
            origin: doorCount,
            fetch: doorFetch,
            sign: ticketSigner,
          }),
        )
      : undefined;
  // The chat media bucket with the API's delete-only key; a member's files go from it and from the homeserver together.
  const deleteChatMedia =
    chatServer && config.CHAT_MEDIA_URL && config.CHAT_MEDIA_ACCESS_KEY && config.CHAT_MEDIA_SECRET_KEY
      ? createDeleteChatMedia(
          chatServer,
          createMediaBucket({
            endpoint: new URL(config.CHAT_MEDIA_URL).origin,
            accessKeyId: config.CHAT_MEDIA_ACCESS_KEY,
            secretAccessKey: config.CHAT_MEDIA_SECRET_KEY,
            fetch: guardedFetch(
              guard,
              {
                ...internalPolicy("chat-media", [new URL(config.CHAT_MEDIA_URL).origin]),
                deletes: true,
              },
              {
                timeoutMs: 5_000,
                maxBytes: 64 * 1024,
              },
            ),
          }),
        )
      : undefined;
  if (chatServer && deleteChatMedia === undefined) log.warn("chat.media_unconfigured", {});
  const chatAccounts = createChatAccountStore(pool);
  const chatKeyCopies = createChatKeyCopies(pdsCall);
  // Account deletion's chat side: the homeserver deactivates and erases the Matrix user, and the door deletes the
  // browsers, lock keys and passkeys it keeps for them (on its count listener, signed with the ticket key). Without
  // either, a member with chat cannot be erased yet and deletion says so.
  const chatLifecycle =
    chatServer && doorCount && doorFetch && ticketSigner
      ? createChatAccountLifecycle(
          chatAccounts,
          {
            ...chatServer,
            deleteMedia: deleteChatMedia ?? (() => Promise.resolve("unavailable" as const)),
          },
          createEraseAtDoor({
            origin: doorCount,
            fetch: doorFetch,
            sign: ticketSigner,
          }),
          Bun.sleep,
          {
            forget: (did) => chatKeyCopies.remove(did),
            left: () => log.warn("chat.space_copy_delete_failed"),
          },
        )
      : undefined;
  return {
    doorCount,
    doorFetch,
    ticketSigner,
    chatServer,
    sessionEndStore,
    sessionEnds,
    deleteChatMedia,
    chatAccounts,
    chatKeyCopies,
    // Without the homeserver no row is drawn at sign-up (wiring/auth.ts drawChatAccount), and nothing is made.
    chatBlocks: createChatBlocks(chatAccounts, chatServer),
    chatAccountMaker: chatServer ? createChatAccountMaker(chatAccounts, chatServer) : undefined,
    chatLifecycle,
  };
}

export type ChatAccounts = Awaited<ReturnType<typeof wireChatAccounts>>;
