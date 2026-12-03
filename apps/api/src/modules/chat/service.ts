// What the chat routes call. No Elysia here: the controller turns each outcome into an HTTP answer. The session id
// stays inside the API; the ticket carries only its one-way reference.
import {
  type ChatAccountStore,
  type ChatHistoryMarks,
  type ChatServer,
  type ChatSetups,
  type ChatSetupState,
  type DoorPasskeyFlags,
  ensureAccount,
  type Localpart,
  setupState,
} from "../../domains/chat/account.ts";
import {
  askedAsSignedIn,
  type DoorAsk,
  type LiveSessions,
  type ReadDoorAsk,
  signedInAt,
  type SpaceCopyOp,
} from "../../domains/chat/door-ask.ts";
import {
  type DoorState,
  sessionRef,
  type TicketGate,
  type TicketSigner,
  ticketBody,
} from "../../domains/chat/ticket.ts";
import type { DeleteChatMedia } from "../../domains/chat/media.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { StepUp, StepUpOptions } from "../passkey/service.ts";

/** A chat passkey as the member's Security settings show it (the door's door.passkey, no key material). */
export type ListedChatPasskey = {
  readonly id: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  /** It holds a wrapped recovery key; false for a passkey without PRF, which cannot unlock on its own. */
  readonly unlocks: boolean;
};

/** The door's chat passkeys of one member, over its internal listener (adapters/chat-door createDoorPasskeys). */
export type DoorPasskeysPort = {
  list(localpart: Localpart): Promise<ListedChatPasskey[] | "unavailable">;
  /** Deletes one of the member's passkeys and its wrapped key: how many are left, or not_found when not theirs. */
  forget(localpart: Localpart, id: string): Promise<{ readonly left: number } | "not_found" | "unavailable">;
};

/**
 * The member's encrypted key copy in their own atproto space (adapters/atproto/pds/space-repo.ts createChatKeyCopies),
 * read and written with their own grant. The file is ciphertext only their recovery key opens.
 */
export type SpaceCopyPort = {
  status(did: Did): Promise<SpaceCopyStatus | "unavailable">;
  save(did: Did, file: Uint8Array, keyCount: number, now: Date): Promise<boolean>;
  read(did: Did): Promise<Uint8Array | null | "unavailable">;
  /** True once there is no copy left, or no space that could hold one. */
  remove(did: Did): Promise<boolean>;
};

/**
 * Whether the member's space keeps a copy, whether this session may write one (the grant's scope, an account not
 * erased, no history deletion since the session began), and the last copy's time and key count.
 */
export type SpaceCopyStatus = {
  readonly available: boolean;
  readonly writable: boolean;
  readonly savedAt: string | null;
  readonly keyCount: number | null;
};

/** The door's count of conversations with new messages for a member, or null when it has none to give. */
export type ChatCountPort = (did: Did) => Promise<number | null>;

export type ChatViewer = { readonly did: Did; readonly sessionId: string };

export type TicketOutcome =
  | { readonly ok: true; readonly ticket: string }
  | {
      readonly ok: false;
      readonly reason: "no_session" | "passkey_missing" | "passkey_required" | "closed" | "unavailable";
    };

export type ChatPort = {
  /**
   * `stepUp`: the member chose their recovery key over their chat passkey, so the unset.sh step-up gates. `second`,
   * the hop's second ticket, each only by an assertion made for this `state` alone, which it uses up: `reset`, "Start
   * setup again", gated `reset`; `force_reset`, "Lost your passkey and recovery key?", the erase key's ticket that
   * replaces the chat identity whatever vault it has, told to the member's inbox.
   */
  ticket(headers: Headers, state: DoorState, stepUp: boolean, second?: "reset" | "force_reset"): Promise<TicketOutcome>;
  /** The localpart of a member's ready chat account, or null; the caller has already been allowed to read them. */
  contact(did: Did): Promise<Localpart | null>;
  count(did: Did): Promise<number | null>;
  /**
   * The door's signed lookup, verified, its jti burnt and its session reference one of the viewer's live sessions;
   * null when refused, "unavailable" when chat is off.
   */
  doorAsk(cmd: DoorAsk["cmd"], token: string): Promise<DoorAsk | null | "unavailable">;
  /** The member whose ready chat account has this localpart, or null. */
  owner(localpart: Localpart): Promise<Did | null>;
  /**
   * The door's Log out of one of its browsers: that device of the member it names ends. True once the homeserver
   * confirmed it, or when the member has no chat account left; null when the envelope is refused.
   */
  endDevice(token: string): Promise<boolean | null | "unavailable">;
  /** The member's public name for a chat partner (ADR 0107): their display name, else their handle; null when neither. */
  name(did: Did): Promise<string | null>;
  /** The door's word on whether the member has a chat passkey: true once kept, null when the envelope is refused. */
  doorPasskeys(token: string): Promise<true | null | "unavailable">;
  /** Where the member's chat setup stands; `not_started` where chat is not configured or they have no account. */
  setup(did: Did): Promise<ChatSetupState>;
  /** The door's report on a member's setup: true once kept, null when the envelope is refused. */
  doorSetup(token: string): Promise<true | null | "unavailable">;
  /** The member's chat passkeys; empty where chat is not configured or they have no chat account. */
  passkeys(did: Did): Promise<ListedChatPasskey[] | "unavailable">;
  /** Deletes one of the caller's chat passkeys, after a fresh unset.sh passkey step-up. */
  forgetPasskey(
    headers: Headers,
    did: Did,
    id: string,
  ): Promise<"forgotten" | "no_session" | "passkey_required" | "not_found" | "unavailable">;
  /**
   * Deletes the history the member's chat resets kept (ChatServer deleteHistory): old messages become unreadable for
   * good, and every file the member sent is deleted from the homeserver and the media bucket. Only after a fresh
   * unset.sh passkey assertion: no other confirmation method counts.
   */
  deleteHistory(
    headers: Headers,
  ): Promise<"deleted" | "no_session" | "passkey_missing" | "passkey_required" | "not_found" | "unavailable">;
  /**
   * The door's `space_copy` ask for `op`, as the member a live unset.sh session of theirs signed in: whether their space
   * keeps a copy and when it was made, a new copy, or the one kept. Null when the envelope is refused.
   */
  spaceCopyStatus(token: string): Promise<SpaceCopyStatus | null | "unavailable">;
  /**
   * The door's `delete_media` ask, after the member's page deleted the message: the file goes from the homeserver and
   * the media bucket. Null when the envelope is refused; not_found for a file that is not the member's.
   */
  deleteMedia(token: string): Promise<true | null | "not_found" | "unavailable">;
  /** Null too for a session that began before the member's last history deletion, or an erased account. */
  saveSpaceCopy(token: string, file: Uint8Array, keyCount: number): Promise<true | null | "unavailable">;
  readSpaceCopy(token: string): Promise<Uint8Array | "not_found" | null | "unavailable">;
};

/** What the chat tells a member's notification inbox (domains/notifications REASONS), with the time as its topic. */
export type ChatNotice = "chat_key_reset" | "chat_history_deleted";

/** The same notice as an email to the member's proven security address: no name, no message, only what happened. */
export function chatNoticeMail(to: string, notice: ChatNotice, time: string, webOrigin: string | undefined) {
  const security = webOrigin === undefined ? "Settings > Security" : `${webOrigin}/settings/security`;
  return notice === "chat_key_reset"
    ? {
        to,
        subject: "Your unset.sh chat key was reset",
        text:
          `Your unset.sh chat key was reset on ${time}. Your old messages stay locked until you enter your old ` +
          `recovery key.\n\nNot you? Review your signed-in browsers and passkeys now: ${security}\n`,
      }
    : {
        to,
        subject: "Your old unset.sh messages were deleted",
        text:
          `The old messages kept for your old recovery keys and every photo and file you sent were deleted on ` +
          `${time}. No old recovery key can open them any more. Text your current key opens is untouched.\n\n` +
          `Not you? Review Security now: ${security}\n`,
      };
}

export function createChat(deps: {
  readonly viewerOf: (headers: Headers) => Promise<ChatViewer | null>;
  /** Whether this session asserted a passkey in the last five minutes: no ticket, so no key import, without. */
  readonly stepUp: (headers: Headers, options?: StepUpOptions) => Promise<StepUp>;
  /** Uses up this session's assertion made for a reset of `state` (POST /me/passkey-assertions `chatReset`); absent, none. */
  readonly takeChatReset?: (headers: Headers, state: DoorState) => Promise<boolean>;
  readonly accounts: ChatAccountStore;
  /** The ticket key; absent where chat is not configured, and then every ticket is unavailable. */
  readonly sign?: TicketSigner;
  /** The homeserver's client API; absent where chat is not configured. */
  readonly server?: Pick<ChatServer, "endDevice" | "forceResetTicket" | "deleteHistory">;
  /**
   * Deletes the member's files from the homeserver and the media bucket. Absent, no bucket keeps any: one file's
   * deletion answers unavailable, and a history deletion goes on and tells `mediaUnconfigured`.
   */
  readonly deleteMedia?: DeleteChatMedia;
  readonly mediaUnconfigured?: () => void;
  /** Adds the member's blocks to their ignored users on the homeserver again; absent, nothing is synced. */
  readonly syncBlocks?: (did: Did) => Promise<unknown>;
  /** Writes a notice to the member's inbox, which `requesterSessionId`'s session cannot hide; absent, none is written. */
  readonly tell?: (did: Did, notice: ChatNotice, topic: string, requesterSessionId?: string) => Promise<void>;
  readonly count: ChatCountPort;
  /** The door's lookups and the viewers' live sessions they are checked against; absent where chat is not configured. */
  readonly doorAsk?: { readonly read: ReadDoorAsk; readonly liveSessions: LiveSessions };
  /** A member's public name; absent, no name is answered. */
  readonly name?: (did: Did) => Promise<string | null>;
  /** Absent, no member has a chat passkey, and every ticket needs the step-up. */
  readonly doorPasskeys?: DoorPasskeyFlags;
  /** Absent, every member's setup is `not_started`. */
  readonly setups?: ChatSetups;
  /** The door's passkey list and delete; absent, the list is empty and nothing can be deleted. */
  readonly doorPasskeyList?: DoorPasskeysPort;
  /** Absent, no member's space keeps a key copy. */
  readonly spaceCopies?: SpaceCopyPort;
  /** Absent, no history deletion is recorded, and a session's copies are never refused for one. */
  readonly historyMarks?: ChatHistoryMarks;
  readonly now?: () => Date;
}): ChatPort {
  const now = deps.now ?? (() => new Date());
  /** The time a notice names: minutes, UTC, as its 64-character topic holds it. */
  const when = () => `${now().toISOString().slice(0, 16).replace("T", " ")} UTC`;
  /** The member a `space_copy` ask for `op` speaks for, or null when it is refused. */
  const copyAsker = async (op: SpaceCopyOp, token: string) => {
    if (deps.doorAsk === undefined) return "unavailable" as const;
    const ask = await deps.doorAsk.read("space_copy", token);
    if (ask?.cmd !== "space_copy" || ask.op !== op) return null;
    // Only the live session that signed the browser in, as for the lookups: it writes and reads the member's PDS.
    const since = await signedInAt(deps.doorAsk.liveSessions, ask);
    return since === null ? null : { did: ask.viewer, since };
  };
  /** An open tab still holds the keys an erase or a history deletion meant to end, so it may not copy them back. */
  const mayCopy = async ({ did, since }: { readonly did: Did; readonly since: Date }) => {
    const account = await deps.accounts.find(did);
    if (account === null || account.state === "deleted") return false;
    const deleted = (await deps.historyMarks?.deletedAt(did)) ?? null;
    return deleted === null || deleted < since;
  };
  const forceReset = async (viewer: ChatViewer): Promise<TicketOutcome> => {
    if (deps.server === undefined) return { ok: false, reason: "unavailable" };
    const account = await ensureAccount(deps.accounts, viewer.did);
    if (!account.ok) return account;
    const ticket = await deps.server.forceResetTicket(account.localpart);
    if (ticket === null) return { ok: false, reason: "unavailable" };
    // Told before the page can use it, so a reset the member did not ask for never goes unannounced.
    await deps.tell?.(viewer.did, "chat_key_reset", when(), viewer.sessionId);
    return { ok: true, ticket };
  };
  return {
    async ticket(headers, state, stepUpAsked, second) {
      const viewer = await deps.viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      if (deps.sign === undefined) return { ok: false, reason: "unavailable" };
      // The gate, decided before the chat account is made, so a refused session changes nothing:
      // - for a member whose door holds an unset.cc chat passkey, unless they chose their recovery key, the ticket says
      //   `door`, even with a fresh step-up: the door verifies that passkey before it redeems (apps/chat-door
      //   domain/browser.ts redeem), so a new browser asks for one passkey, the chat one (Alex);
      // - else a fresh unset.sh passkey step-up gates, and the ticket says `passkey`.
      // The door reported the flag, so a door that is not trusted can lower this gate to its own check, and still
      // decrypts nothing: only the chat passkey's PRF output, in the browser, unwraps the recovery key.
      // - a reset, only by an assertion made for this hop: a step-up made for anything else does not count.
      const stepUp = await deps.stepUp(headers);
      let gate: TicketGate;
      if (second !== undefined) {
        if (stepUp === "no_session" || stepUp === "passkey_missing") return { ok: false, reason: stepUp };
        if ((await deps.takeChatReset?.(headers, state)) !== true) return { ok: false, reason: "passkey_required" };
        if (second === "force_reset") return forceReset(viewer);
        gate = "reset";
      } else if (stepUp !== "no_session" && !stepUpAsked && (await deps.doorPasskeys?.has(viewer.did)) === true)
        gate = "door";
      else if (stepUp === "fresh") gate = "passkey";
      else return { ok: false, reason: stepUp };
      const account = await ensureAccount(deps.accounts, viewer.did);
      if (!account.ok) return account;
      const body = ticketBody(
        { did: viewer.did, localpart: account.localpart, sessionRef: await sessionRef(viewer.sessionId), state, gate },
        now(),
      );
      // Not awaited: a slow homeserver or PDS never delays the sign-in, and the next ticket tries again.
      void deps.syncBlocks?.(viewer.did).catch(() => undefined);
      return { ok: true, ticket: await deps.sign(body) };
    },
    contact: (did) => deps.accounts.readyLocalpart(did),
    count: (did) => deps.count(did),
    async doorAsk(cmd, token) {
      if (deps.doorAsk === undefined) return "unavailable";
      const ask = await deps.doorAsk.read(cmd, token);
      return ask !== null && (await askedAsSignedIn(deps.doorAsk.liveSessions, ask)) ? ask : null;
    },
    owner: (localpart) => deps.accounts.readyOwner(localpart),
    // No live-session check, unlike the lookups: the door also logs a browser out after its unset.sh session ended.
    // A door that is not trusted can end devices of members signed in through it, which reads nothing.
    async endDevice(token) {
      if (deps.doorAsk === undefined || deps.server === undefined) return "unavailable";
      const ask = await deps.doorAsk.read("end_device", token);
      if (ask?.cmd !== "end_device") return null;
      const account = await deps.accounts.find(ask.viewer);
      if (account === null || account.state === "deleted") return true;
      return deps.server.endDevice(account.localpart, ask.deviceId);
    },
    name: async (did) => (deps.name === undefined ? null : deps.name(did)),
    async doorPasskeys(token) {
      if (deps.doorAsk === undefined || deps.doorPasskeys === undefined) return "unavailable";
      const ask = await deps.doorAsk.read("passkeys", token);
      if (ask?.cmd !== "passkeys") return null;
      // "no" only raises the gate back to the step-up, so it needs no live session (a reset may run after unset.sh's
      // session ended); "yes" lowers it, so only the live session that signed the browser in can say it.
      if (ask.has && !(await askedAsSignedIn(deps.doorAsk.liveSessions, ask))) return null;
      await deps.doorPasskeys.set(ask.viewer, ask.has);
      return true;
    },
    setup: async (did) => (deps.setups === undefined ? "not_started" : setupState(await deps.setups.read(did))),
    async passkeys(did) {
      const account = await deps.accounts.find(did);
      if (deps.doorPasskeyList === undefined || account === null) return [];
      return deps.doorPasskeyList.list(account.localpart);
    },
    async forgetPasskey(headers, did, id) {
      // The same rule as a ticket: a stolen session alone cannot take a member's way to unlock away.
      const stepUp = await deps.stepUp(headers);
      if (stepUp === "no_session") return "no_session";
      if (stepUp !== "fresh") return "passkey_required";
      const account = await deps.accounts.find(did);
      if (account === null || deps.doorPasskeyList === undefined) return "not_found";
      const forgotten = await deps.doorPasskeyList.forget(account.localpart, id);
      if (typeof forgotten === "string") return forgotten;
      // The last one gone: the gate falls back to the unset.sh step-up.
      if (forgotten.left === 0) await deps.doorPasskeys?.set(did, false);
      return "forgotten";
    },
    async deleteHistory(headers) {
      const viewer = await deps.viewerOf(headers);
      if (viewer === null) return "no_session";
      const stepUp = await deps.stepUp(headers, { passkeyOnly: true });
      if (stepUp !== "fresh") return stepUp;
      const account = await deps.accounts.find(viewer.did);
      if (account === null || account.state === "deleted") return "not_found";
      // Marked first, so a tab already open cannot copy the old keys back once the copy below is gone.
      await deps.historyMarks?.mark(viewer.did, now());
      // The copy in the member's space holds the old keys too, so it goes first; a later copy holds only what remains.
      if ((await deps.spaceCopies?.remove(viewer.did)) === false) return "unavailable";
      if (deps.server === undefined || !(await deps.server.deleteHistory(account.localpart))) return "unavailable";
      if (deps.deleteMedia === undefined) deps.mediaUnconfigured?.();
      else if ((await deps.deleteMedia(account.localpart, "all")) !== "deleted") return "unavailable";
      await deps.tell?.(viewer.did, "chat_history_deleted", when());
      return "deleted";
    },
    async spaceCopyStatus(token) {
      const asker = await copyAsker("status", token);
      if (asker === null || asker === "unavailable") return asker;
      if (deps.spaceCopies === undefined) return { available: false, writable: false, savedAt: null, keyCount: null };
      const status = await deps.spaceCopies.status(asker.did);
      return status === "unavailable" ? status : { ...status, writable: status.writable && (await mayCopy(asker)) };
    },
    async saveSpaceCopy(token, file, keyCount) {
      const asker = await copyAsker("save", token);
      if (asker === null || asker === "unavailable") return asker;
      if (!(await mayCopy(asker))) return null;
      return (await deps.spaceCopies?.save(asker.did, file, keyCount, now())) === true ? true : "unavailable";
    },
    async readSpaceCopy(token) {
      const asker = await copyAsker("read", token);
      if (asker === null || asker === "unavailable") return asker;
      const file = deps.spaceCopies === undefined ? null : await deps.spaceCopies.read(asker.did);
      return file ?? "not_found";
    },
    async deleteMedia(token) {
      if (deps.doorAsk === undefined || deps.deleteMedia === undefined) return "unavailable";
      const ask = await deps.doorAsk.read("delete_media", token);
      // Only the live session that signed the browser in, as for the lookups: it deletes for good.
      if (ask?.cmd !== "delete_media" || !(await askedAsSignedIn(deps.doorAsk.liveSessions, ask))) return null;
      const account = await deps.accounts.find(ask.viewer);
      if (account === null || account.state === "deleted") return "not_found";
      const deleted = await deps.deleteMedia(account.localpart, ask.mediaId);
      return deleted === "deleted" ? true : deleted === "not_yours" ? "not_found" : "unavailable";
    },
    async doorSetup(token) {
      if (deps.doorAsk === undefined || deps.setups === undefined) return "unavailable";
      const ask = await deps.doorAsk.read("setup", token);
      // Only the live session that signed the browser in may report, as for the lookups: it changes what unset.sh shows.
      if (ask?.cmd !== "setup" || !(await askedAsSignedIn(deps.doorAsk.liveSessions, ask))) return null;
      await deps.setups.report(ask.viewer, ask.state);
      return true;
    },
  };
}
