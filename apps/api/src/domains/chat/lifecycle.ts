// The chat side of the unset.sh account's lifecycle (domains/chat/account.ts has the states): lock, unlock and erase,
// through the homeserver's client API (adapters/chat-server), never an admin credential.
import type { Did } from "../identity/index.ts";
import type { ChatAccountStore, ChatServer } from "./account.ts";
import { TICKET_LIFETIME_S } from "./ticket.ts";

/**
 * The chat side of the unset.sh account's lifecycle, for account deletion and locking to call. Each is safe to repeat
 * and false while the homeserver could not be reached; the account state is set first, so no ticket is signed meanwhile.
 */
export type ChatAccountLifecycle = {
  /** Deleted for good: tickets refused and the Matrix user deactivated and erased (Synapse then refuses its sign-in). */
  erase(did: Did): Promise<boolean>;
  /** Tickets refused and every device ended; the account, its rooms and its keys stay for unlock. */
  lock(did: Did): Promise<boolean>;
  /** Tickets signed again; the member signs in as before and unlocks with their recovery key. */
  unlock(did: Did): Promise<void>;
};

/** A ticket signed just before a lock can still sign in until it expires: lock ends the devices again after that. */
const LAST_TICKET_MS = (TICKET_LIFETIME_S + 5) * 1000;

export function createChatAccountLifecycle(
  store: ChatAccountStore,
  server: ChatServer,
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
): ChatAccountLifecycle {
  return {
    async erase(did) {
      const account = await store.find(did);
      if (account === null) return true;
      await store.close(did, "deleted");
      return server.deactivate(account.localpart);
    },
    async lock(did) {
      const account = await store.find(did);
      if (account === null || account.state === "deleted") return true;
      await store.close(did, "locked");
      const now = await server.endDevices(account.localpart);
      await sleep(LAST_TICKET_MS);
      return (await server.endDevices(account.localpart)) && now;
    },
    unlock: (did) => store.reopen(did),
  };
}
