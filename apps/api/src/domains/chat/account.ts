// A member's chat account: an opaque Matrix localpart kept in a DID-to-localpart row (lifecycle in docs/domains.md).
import type { Did } from "../../shared/identity/index.ts";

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
 * `pending` until the Matrix user exists or the first ticket, then `ready`; `locked` and `deleted` follow the unset.sh
 * account and refuse tickets. Only unlock leaves `locked`.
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

/** When the member last started a lost-everything key reset (app.chat_account.key_reset_at), or null. */
export type ChatKeyResets = {
  mark(did: Did, at: Date): Promise<void>;
  resetAt(did: Did): Promise<Date | null>;
};

/** How long after a lost-everything key reset the people who chat with the member are told of it. */
export const KEY_RESET_NOTICE_MS = 30 * 24 * 60 * 60 * 1000;

/** The reset to tell a chat partner of: one inside the notice window, else null. */
export const noticedReset = (at: Date | null, now: Date): Date | null =>
  at !== null && now.getTime() - at.getTime() < KEY_RESET_NOTICE_MS ? at : null;

/** Up to `limit` pending rows, for the sweep that makes their Matrix users. */
export type PendingChatAccounts = {
  pending(limit: number): Promise<{ readonly did: Did; readonly localpart: Localpart }[]>;
  /** Up to `limit` members (a stored sign-in) with no row: those from before chat was configured. */
  unassigned(limit: number): Promise<Did[]>;
};

/**
 * Where a member's chat setup stands, for unset.sh's reminders (GET /me/chat/setup); `key_saved` is only the door's
 * word (docs/discrepancies.md D001).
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
 * What the API does to a member's Matrix user through the homeserver's client API (libs/chat-server), each safe to
 * repeat and true once the homeserver confirmed it.
 */
export type ChatServer = {
  create(localpart: Localpart): Promise<boolean>;
  endDevice(localpart: Localpart, deviceId: string): Promise<boolean>;
  endDevices(localpart: Localpart): Promise<boolean>;
  deactivate(localpart: Localpart): Promise<boolean>;
  /**
   * The lost-everything reset's ticket (`cmd` force_reset), signed with the erase key; it passes one cross-signing
   * upload. Null without the key.
   */
  forceResetTicket(localpart: Localpart): Promise<string | null>;
  /**
   * Deletes the history earlier resets kept: every backup version the archive (ARCHIVE_TYPE) names except the current
   * one, then the archive. True once done or when none.
   */
  deleteHistory(localpart: Localpart): Promise<boolean>;
  /** Deletes every backup version, the current one included, then the archive. True once done, or for a closed account. */
  deleteAllBackups(localpart: Localpart): Promise<boolean>;
  /**
   * The member's devices other than the API's own short sign-in, by display name and last use (never the address), and
   * how many rooms they are in, for their data export; null when the homeserver did not answer.
   */
  held(localpart: Localpart): Promise<{
    readonly devices: readonly { readonly name: string | null; readonly lastSeenAt: Date | null }[];
    readonly joinedRooms: number;
  } | null>;
  /**
   * Lets the member's next invite to `friend`, in the next ten minutes, join them at once (the module's friend grant).
   */
  befriend(localpart: Localpart, friend: Localpart): Promise<boolean>;
  /**
   * Adds `others` to the member's ignored users (`on`) or takes them off; true once the homeserver kept it. `may` is
   * asked once it is this change's turn: nothing is changed when it says no.
   */
  ignore(
    localpart: Localpart,
    others: readonly Localpart[],
    on: boolean,
    may?: () => Promise<boolean>,
  ): Promise<boolean>;
  /**
   * The member's uploads: `media` named (unknown ids left out), or a batch of their oldest for "all", each with its
   * media-bucket key. "not_yours" for another member's id; null when unanswered.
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

/** Matrix's ignored users (spec v1.18): Synapse hides the invites and events of anyone listed. */
export const IGNORED_TYPE = "m.ignored_user_list";

/**
 * Keeps blocks on the chat side: `me` ignores `other` there. Does nothing without chat or a chat account; false when
 * the homeserver did not keep it, or `may`, asked right before the change, said no.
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
    async keep(me: Did, other: Did, on: boolean, may?: () => Promise<boolean>): Promise<boolean> {
      if (server === undefined) return true;
      const [mine, theirs] = await Promise.all([open(me), open(other)]);
      return mine === null || theirs === null || server.ignore(mine, [theirs], on, may);
    },
    /**
     * Re-adds every member `me` blocked to their ignored users, for a block whose chat step failed or predates chat.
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
 * Makes the Matrix users of pending rows and marks them ready, right after a sign-in and from the hourly sweep. A
 * homeserver outage leaves rows pending and never slows sign-in.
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
     * A new member's pending row, drawn at sign-up so others can send a request before chat opens; a failure is left to
     * the first ticket.
     */
    async draw(did: Did): Promise<void> {
      try {
        await store.draw(did, newLocalpart());
      } catch {
        // The first chat ticket draws it.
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
