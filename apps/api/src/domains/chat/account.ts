// A member's chat account. Their Matrix user is an opaque random localpart,
// never derived from the DID or handle, so a Synapse key query cannot confirm who has chat. The API keeps the DID to
// localpart mapping. Where chat is configured, the row is drawn right after the unset.sh account (createChatAccountMaker
// `draw`, from Better Auth's account hook) and the API then
// makes the Matrix user with a server sign-in (apps/chat-server-policy ticket_login.py), so others can send a message
// request before the member opens chat; a member from before that gets the row from the sweep or their first chat ticket. Lock, unlock and erase follow the unset.sh account: a locked or deleted
// account gets no ticket, so no new sign-in, and its devices are ended through the homeserver's client API.
import type { Did } from "../identity/index.ts";

export { LOCALPART } from "@unset-sh/chat-envelope";

declare const localpartBrand: unique symbol;
/** The chat user's Matrix localpart: 24 random lower-case letters and digits, about 124 bits. */
export type Localpart = string & { readonly [localpartBrand]: true };

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/** The largest multiple of 36 a byte holds, so `byte % 36` stays uniform. */
const UNBIASED = 252;

/** A fresh localpart from `random` (crypto.getRandomValues), by rejection sampling. */
export function newLocalpart(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)) {
  let out = "";
  while (out.length < 24) {
    for (const byte of random(new Uint8Array(32))) {
      if (byte < UNBIASED && out.length < 24) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out as Localpart;
}

/**
 * `pending` until the Matrix user is made or the first ticket, then `ready`; `locked` and `deleted` follow the unset.sh account and refuse
 * tickets. Only unlock leaves `locked`, and nothing leaves `deleted`.
 */
export type ChatAccountState = "pending" | "ready" | "locked" | "deleted";
export type ChatAccount = { readonly localpart: Localpart; readonly state: ChatAccountState };

/** The rows, which the Postgres adapter keeps. */
export type ChatAccountStore = {
  find(did: Did): Promise<ChatAccount | null>;
  /** Inserts a pending row unless the member has one, and answers the row that stands. */
  draw(did: Did, localpart: Localpart): Promise<ChatAccount>;
  /** Moves a pending row to ready; any other state stays. */
  markReady(did: Did): Promise<void>;
  /** Moves a row that is not deleted to `state`. */
  close(did: Did, state: "locked" | "deleted"): Promise<void>;
  /** Moves a locked row back to ready. */
  reopen(did: Did): Promise<void>;
  /** The localpart of a ready account, or null. */
  readyLocalpart(did: Did): Promise<Localpart | null>;
  /** The member whose account with this localpart is ready, or null. */
  readyOwner(localpart: Localpart): Promise<Did | null>;
};

/** When the member last deleted their chat history (app.chat_account.history_deleted_at), or null. */
export type ChatHistoryMarks = {
  mark(did: Did, at: Date): Promise<void>;
  deletedAt(did: Did): Promise<Date | null>;
};

/** Up to `limit` pending rows, for the sweep that makes their Matrix users. */
export type PendingChatAccounts = {
  pending(limit: number): Promise<{ readonly did: Did; readonly localpart: Localpart }[]>;
  /** Up to `limit` members (a stored sign-in) with no row: those from before chat was configured. */
  unassigned(limit: number): Promise<Did[]>;
};

/**
 * Where a member's chat setup stands, for unset.sh's reminders (GET /me/chat/setup). The door reports a saved key
 * (after the vault is written) or a setup no browser can finish; a saved key is `ready`, the chat passkey stays optional
 * (docs/discrepancies.md D001). `key_saved` is only the door's word, never an answer.
 */
export type ChatSetupState = "not_started" | "key_saved" | "ready" | "needs_attention";
export type ChatSetupReport = "key_saved" | "needs_attention";

/** The door's reports (app.chat_account.chat_setup); null for a member without a chat account. */
export type ChatSetups = {
  read(did: Did): Promise<ChatSetupReport | "not_started" | null>;
  /** `needs_attention` never replaces a saved key: a browser that read the account mid-setup must not undo it. */
  report(did: Did, state: ChatSetupReport): Promise<void>;
};

export const setupState = (row: Awaited<ReturnType<ChatSetups["read"]>>): ChatSetupState =>
  row === null ? "not_started" : row === "key_saved" ? "ready" : row;

/** Whether a member has an unset.cc chat passkey at the door, as the door last said (app.chat_account.door_passkey). */
export type DoorPasskeyFlags = {
  has(did: Did): Promise<boolean>;
  set(did: Did, has: boolean): Promise<void>;
};

/**
 * What the API does to a member's Matrix user through the homeserver's client API (adapters/chat-server), each safe
 * to repeat and true once the homeserver confirmed it: make the user and leave no device, end one device, end every
 * device (the account and its keys stay), or deactivate the account and erase it.
 */
export type ChatServer = {
  create(localpart: Localpart): Promise<boolean>;
  endDevice(localpart: Localpart, deviceId: string): Promise<boolean>;
  endDevices(localpart: Localpart): Promise<boolean>;
  deactivate(localpart: Localpart): Promise<boolean>;
  /**
   * The lost-everything reset's ticket for the member's chat page, signed with the erase key (`cmd` force_reset): it
   * passes one cross-signing upload and nothing else (apps/chat-server-policy `org.unset.force_reset`). Null without
   * the erase key.
   */
  forceResetTicket(localpart: Localpart): Promise<string | null>;
  /**
   * Deletes the history earlier resets kept: every backup version the archive (ARCHIVE_TYPE) names, never the current
   * one, then the archive itself. True once done, or when there was none.
   */
  deleteHistory(localpart: Localpart): Promise<boolean>;
  /** Lets the member's next invite to `friend`, in the next ten minutes, join them at once (the module's friend grant). */
  befriend(localpart: Localpart, friend: Localpart): Promise<boolean>;
  /** Adds `others` to the member's ignored users (`on`) or takes them off; true once the homeserver kept it. */
  ignore(localpart: Localpart, others: readonly Localpart[], on: boolean): Promise<boolean>;
  /**
   * The member's uploads: `media` named (an id no upload has is left out), or a batch of their oldest for "all", each
   * with its object's key in the media bucket. "not_yours" when one named is someone else's; null when unanswered.
   */
  listMedia(
    localpart: Localpart,
    media: "all" | readonly MediaId[],
  ): Promise<readonly ChatUpload[] | "not_yours" | null>;
  /** Deletes the homeserver's records and local copies of these uploads of the member; true once done. */
  forgetMedia(localpart: Localpart, media: readonly MediaId[]): Promise<boolean>;
};

/** A homeserver media id (Synapse's random_string(24), ASCII letters), the last part of an mxc:// URI. */
export type MediaId = string & { readonly __brand: "MediaId" };
export const MEDIA_ID = /^[A-Za-z]{24}$/;
export type ChatUpload = { readonly mediaId: MediaId; readonly key: string };

/** Matrix's ignored users (spec v1.18 "Ignoring Users"): Synapse hides the invites and events of anyone listed. */
export const IGNORED_TYPE = "m.ignored_user_list";

/**
 * Keeps blocks on the chat side: `me` ignores `other` there while the block stands. Nothing to do where chat is not
 * configured or either member has no chat account; false when the homeserver did not keep it.
 */
export function createChatBlocks(
  store: Pick<ChatAccountStore, "find">,
  server: Pick<ChatServer, "ignore"> | undefined,
) {
  const open = async (did: Did) => {
    const row = await store.find(did);
    return row === null || row.state === "deleted" ? null : row.localpart;
  };
  return {
    async keep(me: Did, other: Did, on: boolean): Promise<boolean> {
      if (server === undefined) return true;
      const [mine, theirs] = await Promise.all([open(me), open(other)]);
      return mine === null || theirs === null || server.ignore(mine, [theirs], on);
    },
    /**
     * Adds every member `me` blocked to their ignored users, again: a block whose chat step failed, or made before
     * either side had chat, reaches chat at the blocker's next ticket.
     */
    async sync(me: Did, blocked: Iterable<string>): Promise<boolean> {
      const mine = server === undefined ? null : await open(me);
      if (server === undefined || mine === null) return true;
      const theirs = (await Promise.all([...blocked].map((did) => open(did as Did)))).filter((l) => l !== null);
      return theirs.length === 0 || server.ignore(mine, theirs, true);
    },
  };
}

/** The account data where the chat page keeps each reset's old vault (apps/chat matrix/recovery.ts ARCHIVE_TYPE). */
export const ARCHIVE_TYPE = "sh.unset.chat.archived_vaults";

export type EnsuredAccount =
  { readonly ok: true; readonly localpart: Localpart } | { readonly ok: false; readonly reason: "closed" };

/** The member's account for a ticket: drawn on the first, closed when locked or deleted. */
export async function ensureAccount(store: ChatAccountStore, did: Did): Promise<EnsuredAccount> {
  const account = (await store.find(did)) ?? (await store.draw(did, newLocalpart()));
  if (account.state === "locked" || account.state === "deleted") return { ok: false, reason: "closed" };
  if (account.state === "pending") await store.markReady(did);
  return { ok: true, localpart: account.localpart };
}

/** Accounts made per sweep; the rest wait for the next run, so one run stays within its deadline. */
const PER_SWEEP = 50;

/**
 * Makes the Matrix users of pending rows and marks them ready: once right after a sign-in, and again from the hourly
 * session sweep. A homeserver that is down leaves the row pending; it never fails or slows the sign-in.
 */
export function createChatAccountMaker(
  store: Pick<ChatAccountStore, "find" | "markReady" | "draw"> & PendingChatAccounts,
  server: Pick<ChatServer, "create">,
) {
  const make = async (did: Did, localpart: Localpart): Promise<boolean> => {
    if (!(await server.create(localpart))) return false;
    await store.markReady(did);
    return true;
  };
  return {
    /**
     * A new member's pending row, drawn at sign-up where chat is configured (adapters/auth `drawChatAccount`), so
     * others can send them a request before they open chat. A failure is left to their first ticket's ensureAccount.
     */
    async draw(did: Did): Promise<void> {
      try {
        await store.draw(did, newLocalpart());
      } catch {
        // No row yet: the first chat ticket draws it.
      }
    },
    /** One member's try after their sign-in; the row stays pending for the sweep when this fails. */
    async now(did: Did): Promise<void> {
      try {
        const account = await store.find(did);
        if (account?.state === "pending") await make(did, account.localpart);
      } catch {
        // Still pending; the sweep tries again.
      }
    },
    /** The accounts made this run; members without a row get one first, so others can message them. */
    async sweep(options: { readonly signal?: AbortSignal } = {}): Promise<number> {
      for (const did of await store.unassigned(PER_SWEEP)) {
        if (options.signal?.aborted) break;
        await store.draw(did, newLocalpart());
      }
      let made = 0;
      for (const { did, localpart } of await store.pending(PER_SWEEP)) {
        if (options.signal?.aborted) break;
        if (await make(did, localpart)) made += 1;
      }
      return made;
    },
  };
}
