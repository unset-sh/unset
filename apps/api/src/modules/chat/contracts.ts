import type { ChatSetupState, Localpart } from "../../domains/chat/account.ts";
import type { DoorAsk } from "../../domains/chat/door-ask.ts";
import type { DoorState } from "../../domains/chat/ticket.ts";
import type { Did } from "../../domains/identity/index.ts";

/** A chat passkey as the member's Security settings show it (the door's door.passkey, no key material). */
/** A chat partner as the page shows them: their public name, the handle that verifies, and the official badge. */
export type PartnerIdentity = { readonly name: string; readonly handle?: string; readonly official: boolean };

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
  /** Deletes the passkeys the member's resets retired, whose old wrapped keys opened their history: true once gone. */
  forgetRetired(localpart: Localpart): Promise<boolean>;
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
  /**
   * Before `viewer` messages `other`: when each holds the other as an accepted friend, the request is accepted at once.
   * True when the homeserver took it.
   */
  befriend(viewer: Did, other: Did): Promise<boolean>;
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
  /** The member's public name for a chat partner: their display name, else their handle; null when neither. */
  name(did: Did): Promise<PartnerIdentity | null>;
  /** The member's last lost-everything key reset while chat partners are still told of it, else null. */
  keyReset(did: Did): Promise<Date | null>;
  /** The door's word on whether the member has a chat passkey: true once kept, null when the envelope is refused. */
  doorPasskeys(token: string): Promise<true | null | "unavailable">;
  /**
   * The door's question whether an assertion made on unset.cc is of the member's own unset.sh passkey, over the
   * challenge its envelope names: the credential id, null when the envelope or the assertion is refused.
   */
  doorVerifyPasskey(
    token: string,
    assertion: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly credentialId: string } | null | "unavailable">;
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
