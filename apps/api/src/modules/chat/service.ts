// What the chat routes call. No Elysia here: the controller turns each outcome into an HTTP answer. The session id
// stays inside the API; the ticket carries only its one-way reference.
import {
  type ChatAccountStore,
  type CreateChatAccount,
  ensureAccount,
  type Localpart,
} from "../../domains/chat/account.ts";
import { askedAsSignedIn, type DoorAsk, type LiveSessions, type ReadDoorAsk } from "../../domains/chat/door-ask.ts";
import { type DoorState, sessionRef, type TicketSigner, ticketBody } from "../../domains/chat/ticket.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { StepUp } from "../passkey/service.ts";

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
  ticket(headers: Headers, state: DoorState): Promise<TicketOutcome>;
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
  /** The member's public name for a chat partner (ADR 0107): their display name, else their handle; null when neither. */
  name(did: Did): Promise<string | null>;
};

export function createChat(deps: {
  readonly viewerOf: (headers: Headers) => Promise<ChatViewer | null>;
  /** Whether this session asserted a passkey in the last five minutes (Fix 4): no ticket, so no key import, without. */
  readonly stepUp: (headers: Headers) => Promise<StepUp>;
  readonly accounts: ChatAccountStore;
  /** chat-admin and the ticket key; absent where chat is not configured, and then every ticket is unavailable. */
  readonly ticketing?: { readonly create: CreateChatAccount; readonly sign: TicketSigner };
  readonly count: ChatCountPort;
  /** The door's lookups and the viewers' live sessions they are checked against; absent where chat is not configured. */
  readonly doorAsk?: { readonly read: ReadDoorAsk; readonly liveSessions: LiveSessions };
  /** A member's public name; absent, no name is answered. */
  readonly name?: (did: Did) => Promise<string | null>;
  readonly now?: () => Date;
}): ChatPort {
  const now = deps.now ?? (() => new Date());
  return {
    async ticket(headers, state) {
      const viewer = await deps.viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      if (deps.ticketing === undefined) return { ok: false, reason: "unavailable" };
      // Before the chat account is made, so a session without a step-up changes nothing.
      const stepUp = await deps.stepUp(headers);
      if (stepUp !== "fresh") return { ok: false, reason: stepUp };
      const account = await ensureAccount({ store: deps.accounts, create: deps.ticketing.create }, viewer.did);
      if (!account.ok) return account;
      const body = ticketBody(
        { did: viewer.did, localpart: account.localpart, sessionRef: await sessionRef(viewer.sessionId), state },
        now(),
      );
      return { ok: true, ticket: await deps.ticketing.sign(body) };
    },
    contact: (did) => deps.accounts.readyLocalpart(did),
    count: (did) => deps.count(did),
    async doorAsk(cmd, token) {
      if (deps.doorAsk === undefined) return "unavailable";
      const ask = await deps.doorAsk.read(cmd, token);
      return ask !== null && (await askedAsSignedIn(deps.doorAsk.liveSessions, ask)) ? ask : null;
    },
    owner: (localpart) => deps.accounts.readyOwner(localpart),
    name: async (did) => (deps.name === undefined ? null : deps.name(did)),
  };
}
