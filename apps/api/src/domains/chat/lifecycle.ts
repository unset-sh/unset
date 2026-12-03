// The chat side of the unset.sh account's lifecycle (domains/chat/account.ts has the states): lock, unlock and erase,
// through the homeserver's client API (adapters/chat-server), never an admin credential, and for erase the chat door
// too (adapters/chat-door), which keeps the member's browsers, lock keys and passkeys, and the key copy in their space.
import type { Did } from "../identity/index.ts";
import type { ChatAccountStore, ChatServer, Localpart } from "./account.ts";
import type { DeleteChatMedia } from "./media.ts";
import { TICKET_LIFETIME_S } from "./ticket.ts";

/**
 * The chat side of the unset.sh account's lifecycle, for account deletion and locking to call. Each is safe to repeat
 * and false while the homeserver could not be reached; the account state is set first, so no ticket is signed meanwhile.
 */
export type ChatAccountLifecycle = {
  /**
   * Deleted for good: tickets refused, the Matrix user deactivated and erased (Synapse then refuses its sign-in), every
   * file they sent deleted from the homeserver and the media bucket, and every row the door keeps for them deleted.
   * Until all confirm, the account is only locked, and deleting the unset.sh account again finishes it.
   */
  erase(did: Did): Promise<boolean>;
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
  /** Without `deleteMedia` no media bucket is configured, so no file was kept: erase goes on and tells `mediaUnconfigured`. */
  server: Pick<ChatServer, "deactivate" | "endDevices"> & {
    readonly deleteMedia?: DeleteChatMedia;
    readonly mediaUnconfigured?: () => void;
  },
  eraseAtDoor: EraseAtDoor,
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
  /** Deletes the key copy in the member's own space (true once gone) and reports one left; absent, none is kept. */
  spaceCopy?: { readonly forget: (did: Did) => Promise<boolean>; readonly left: () => void },
): ChatAccountLifecycle {
  const filesGone = async (localpart: Localpart) => {
    if (server.deleteMedia === undefined) return (server.mediaUnconfigured?.(), true);
    return (await server.deleteMedia(localpart, "all")) === "deleted";
  };
  return {
    async erase(did) {
      const account = await store.find(did);
      if (account === null) return true;
      // Locked while the homeserver and the door work: no ticket is signed, and a deletion that stops here leaves an
      // account the member can still unlock. Deleted only once both confirmed.
      await store.close(did, "locked");
      // The files after the deactivation, which ends every token, so no upload can slip in after the list.
      const [deactivated, erased] = await Promise.all([
        server.deactivate(account.localpart).then(async (done) => done && (await filesGone(account.localpart))),
        eraseAtDoor(account.localpart),
      ]);
      // After the door's rows, so no open tab copies the keys back. Tried, not required: a PDS that never answers must
      // not keep the member from deleting their unset.sh account.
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
