// What the chat routes call. No Elysia here: the controller turns each outcome into an HTTP answer. The session id
// stays inside the API; the ticket carries only its one-way reference.
import {
  type ChatAccountStore,
  type ChatHistoryMarks,
  type ChatKeyResets,
  noticedReset,
  type ChatServer,
  type ChatSetups,
  type DoorPasskeyFlags,
  ensureAccount,
  setupState,
} from "../../domains/chat/account.ts";
import {
  askedAsSignedIn,
  type CheckUnsetPasskey,
  type LiveSessions,
  type ReadDoorAsk,
} from "../../domains/chat/door-ask.ts";
import {
  type DoorState,
  sessionRef,
  type TicketGate,
  type TicketSigner,
  ticketBody,
} from "../../domains/chat/ticket.ts";
import type { DeleteChatMedia } from "../../domains/chat/media.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { StepUp, StepUpOptions } from "../security/passkey/contracts.ts";
import type { ChatNotice } from "../../domains/chat/notice.ts";
import { createChatKeyCopy } from "./key-copy.ts";
import type {
  ChatCountPort,
  ChatPort,
  ChatViewer,
  DoorPasskeysPort,
  SpaceCopyPort,
  TicketOutcome,
  PartnerIdentity,
} from "./contracts.ts";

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
  readonly server?: Pick<ChatServer, "endDevice" | "forceResetTicket" | "deleteHistory" | "befriend">;
  /** Whether each member holds the other as an accepted friend; absent, no request skips acceptance. */
  readonly friends?: (one: Did, other: Did) => Promise<boolean>;
  /** Deletes the member's files from the homeserver and the media bucket; absent, that answers unavailable. */
  readonly deleteMedia?: DeleteChatMedia;
  /** Adds the member's blocks to their ignored users on the homeserver again; absent, nothing is synced. */
  readonly syncBlocks?: (did: Did) => Promise<unknown>;
  /** Writes a notice to the member's inbox, which `requesterSessionId`'s session cannot dismiss; absent, none is written. */
  readonly tell?: (did: Did, notice: ChatNotice, topic: string, requesterSessionId?: string) => Promise<void>;
  readonly count: ChatCountPort;
  /** The door's lookups and the viewers' live sessions they are checked against; absent where chat is not configured. */
  readonly doorAsk?: { readonly read: ReadDoorAsk; readonly liveSessions: LiveSessions };
  /** A member's public name; absent, no name is answered. */
  readonly name?: (did: Did) => Promise<PartnerIdentity | null>;
  /** Absent, no member has a chat passkey, and every ticket needs the step-up. */
  readonly doorPasskeys?: DoorPasskeyFlags;
  /** Absent, no unset.sh passkey unlocks chat: the door keeps to its own chat passkeys. */
  readonly unsetPasskeys?: CheckUnsetPasskey;
  /** Absent, every member's setup is `not_started`. */
  readonly setups?: ChatSetups;
  /** The door's passkey list and delete; absent, the list is empty and nothing can be deleted. */
  readonly doorPasskeyList?: DoorPasskeysPort;
  /** Absent, no member's space keeps a key copy. */
  readonly spaceCopies?: SpaceCopyPort;
  /** Absent, no history deletion is recorded, and a session's copies are never refused for one. */
  readonly historyMarks?: ChatHistoryMarks;
  /** Absent, no key reset is recorded, and no partner is told of one. */
  readonly keyResets?: ChatKeyResets;
  readonly now?: () => Date;
}): ChatPort {
  const now = deps.now ?? (() => new Date());
  /** The time a notice names: minutes, UTC, as its 64-character topic holds it. */
  const when = () => `${now().toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const forceReset = async (viewer: ChatViewer): Promise<TicketOutcome> => {
    if (deps.server === undefined) return { ok: false, reason: "unavailable" };
    const account = await ensureAccount(deps.accounts, viewer.did);
    if (!account.ok) return account;
    const ticket = await deps.server.forceResetTicket(account.localpart);
    if (ticket === null) return { ok: false, reason: "unavailable" };
    // Told before the page can use it, so a reset the member did not ask for never goes unannounced, to them or to
    // the people they chat with.
    await deps.keyResets?.mark(viewer.did, now());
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
      //   domain/browser.ts redeem), so a new browser asks for one passkey, the chat one;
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
      // The port logs its own failure.
      // ast-grep-ignore: no-silent-catch
      void deps.syncBlocks?.(viewer.did).catch(() => undefined);
      return { ok: true, ticket: await deps.sign(body) };
    },
    contact: (did) => deps.accounts.readyLocalpart(did),
    async befriend(viewer, other) {
      if (deps.server === undefined || deps.friends === undefined || !(await deps.friends(viewer, other))) return false;
      const [mine, theirs] = await Promise.all([
        deps.accounts.readyLocalpart(viewer),
        deps.accounts.readyLocalpart(other),
      ]);
      return mine !== null && theirs !== null && deps.server.befriend(mine, theirs);
    },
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
    keyReset: async (did) => noticedReset((await deps.keyResets?.resetAt(did)) ?? null, now()),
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
    async doorVerifyPasskey(token, assertion) {
      if (deps.doorAsk === undefined || deps.unsetPasskeys === undefined) return "unavailable";
      const ask = await deps.doorAsk.read("verify_passkey", token);
      if (ask?.cmd !== "verify_passkey") return null;
      // Only the live session that signed the browser in may ask: this unlocks chat as a passkey step-up would.
      if (!(await askedAsSignedIn(deps.doorAsk.liveSessions, ask))) return null;
      const credentialId = await deps.unsetPasskeys(ask.viewer, ask.challenge, assertion);
      return credentialId === null ? null : { credentialId };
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
      // Their retired passkeys opened old keys to that history, so they go with it.
      if (deps.doorPasskeyList !== undefined && !(await deps.doorPasskeyList.forgetRetired(account.localpart)))
        return "unavailable";
      if ((await deps.deleteMedia?.(account.localpart, "all")) !== "deleted") return "unavailable";
      await deps.tell?.(viewer.did, "chat_history_deleted", when(), viewer.sessionId);
      return "deleted";
    },
    ...createChatKeyCopy(deps, now),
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
