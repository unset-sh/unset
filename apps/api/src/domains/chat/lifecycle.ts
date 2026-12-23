// The chat side of the unset.sh account's lifecycle (states in account.ts): lock, unlock and erase through the
// homeserver's client API (libs/chat-server), and for erase the chat door's rows and key copy (libs/chat-door).
import type { Did } from "../../shared/identity/index.ts";
import type { ChatAccountStore, ChatServer, Localpart } from "./account.ts";
import type { DeleteChatMedia } from "./media.ts";
import { TICKET_LIFETIME_S } from "./ticket.ts";

/**
 * The chat side of account deletion and locking. Each is safe to repeat and false while the homeserver could not be
 * reached; the account state is set first, so no ticket is signed meanwhile.
 */
export type ChatAccountLifecycle = {
  /**
   * Deleted for good: tickets refused, every key backup deleted, the Matrix user erased, every uploaded file and every
   * door row deleted. Until all confirm the account stays locked, and deleting again finishes it.
   */
  readonly erase: (did: Did) => Promise<boolean>;
  /** Tickets refused and every device ended; the account, its rooms and its keys stay for unlock. */
  lock(did: Did): Promise<boolean>;
  /** Tickets signed again; the member signs in as before and unlocks with their recovery key. */
  unlock(did: Did): Promise<void>;
};

/** Asks the door to delete every row it keeps for the member: true once it did. */
export type EraseAtDoor = (localpart: Localpart) => Promise<boolean>;

/** A ticket signed just before a lock can still sign in until it expires: lock ends the devices again after that. */
const LAST_TICKET_MS = (TICKET_LIFETIME_S + 5) * 1000;

export function createChatAccountLifecycle(
  store: ChatAccountStore,
  server: Pick<ChatServer, "deactivate" | "deleteAllBackups" | "endDevices"> & {
    readonly deleteMedia: DeleteChatMedia;
  },
  eraseAtDoor: EraseAtDoor,
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
  /** Deletes the key copy in the member's own space (true once gone) and reports one left; absent, none is kept. */
  spaceCopy?: { readonly forget: (did: Did) => Promise<boolean>; readonly left: () => void },
): ChatAccountLifecycle {
  return {
    async erase(did) {
      const account = await store.find(did);
      if (account === null) return true;
      // Locked while the homeserver and the door work, so a deletion that stops here leaves an account the member can
      // unlock.
      await store.close(did, "locked");
      // Before the deactivation, which ends the sign-in it needs; an account already deactivated has none left.
      if (!(await server.deleteAllBackups(account.localpart))) return false;
      // The files after the deactivation, which ends every token, so no upload slips in after the list.
      const [deactivated, erased] = await Promise.all([
        server
          .deactivate(account.localpart)
          .then(async (done) => done && (await server.deleteMedia(account.localpart, "all")) === "deleted"),
        eraseAtDoor(account.localpart),
      ]);
      // After the door's rows, so no open tab copies the keys back; best effort, so a silent PDS cannot block deleting
      // the account.
      if (spaceCopy !== undefined && !(await spaceCopy.forget(did).catch(() => false))) spaceCopy.left();
      if (!(deactivated && erased)) return false;
      await store.close(did, "deleted");
      return true;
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
