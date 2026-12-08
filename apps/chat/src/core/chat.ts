// The chat page's own words for where it stands (Undefined6799/unset ADR 0099 decision 3). Screens see only these;
// matrix/ turns the SDK's objects into them, so no SDK type reaches a screen.
import type { Conversations, Partner } from "./conversations.ts";
import type { AddOutcome } from "./passkey-unlock.ts";

/** What the door handed this page at redeem. Held in this page's memory only, never stored. */
export type ChatSession = {
  readonly accessToken: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly expiresAtMs: number;
  /** The 32-byte lock key of this browser's local key store (old ADR 0095 decision 4). */
  readonly storageKey: Uint8Array;
  /** The door made this device just now: what the browser kept for the account is an ended device's, and is wiped. */
  readonly newDevice: boolean;
};

/** What an unlock with a typed key came to: a wrong key is said plainly and asked again. */
export type UnlockOutcome = "unlocked" | "wrong_key" | "unfinished" | "failed";

/**
 * - signing_in: the hop, the redeem or the first sync is under way.
 * - setting_up: the account's keys are being made or stored (old ADR 0100).
 * - save_key: the new recovery key, shown once. `save` stores it: the member saying it is saved is the confirmation,
 *   and copying it is not. `cancel`, only when a new key would replace a working one, keeps the old key.
 * - setup_prompt: the box, where setup never runs: it sends the member to a unset.cc tab to finish.
 * - interrupted: a setup stopped half-way in a browser that is gone; this one cannot finish it. `restart`, in a tab when
 *   the server holds no vault key and no backup, signs in again with an unset.sh passkey assertion for the reset; back
 *   from it (`confirmed`), the click replaces the identity and starts over with a new key. `startOver`, in a tab when
 *   part of a vault or a backup was written, takes the lost-everything hop instead (`lost_confirm` once back).
 * - setup_elsewhere: another browser of the account is setting up right now; `takeOver` sets up here instead.
 * - passkey: the ticket asks for the account's unset.cc chat passkey, which also unlocks; `use` asks for it,
 *   `recover` signs in with the unset.sh passkey instead, for the recovery key.
 * - offer_passkey: the recovery key is in hand (`made` just now, or typed): `add` makes a chat passkey for this
 *   browser and wraps the key for it; `skip` goes on without. `tabOnly`: this browser makes passkeys only in a
 *   top-level tab (Safari in the box), so the page offers the tab before it tries.
 * - locked: this browser is not cross-signed, so it receives no message keys and shows no messages; `unlock` tries a
 *   typed recovery key; `lost`, in a tab, starts "Lost your passkey and recovery key?" with its hop.
 * - lost_confirm: back from that hop: `reset` archives the old vault, replaces the identity and starts setup with a
 *   new key. Old messages stay locked until the old recovery key is entered (`oldKey` once ready).
 * - ready: `conversations` is what the screens use; `names` looks up a partner's public name (old ADR 0107);
 *   `openWith` is the chat id a Message link asked for, "not_found" when the door had none,
 *   "rate_limited" when the door refused to look it up for now, or null; `newKey` replaces the recovery key; `oldKey`
 *   reads the history an earlier reset kept with the recovery key of that time; `fromSpace` reads the encrypted copy
 *   of the keys the member's own atproto space keeps.
 * - open_elsewhere: another tab of this browser holds chat; `useHere` takes it over.
 * - error: a fixed code, never a message from elsewhere.
 */
export type ChatState =
  | { readonly kind: "signing_in" }
  | { readonly kind: "setting_up" }
  | { readonly kind: "save_key"; readonly key: string; readonly save: () => void; readonly cancel?: () => void }
  | { readonly kind: "setup_prompt" }
  | {
      readonly kind: "interrupted";
      readonly restart?: () => void;
      readonly confirmed?: true;
      readonly startOver?: () => void;
    }
  | { readonly kind: "setup_elsewhere"; readonly takeOver: () => void }
  | { readonly kind: "passkey"; readonly use: () => void; readonly recover: () => void; readonly lost?: () => void }
  | { readonly kind: "lost_confirm"; readonly reset: () => void }
  | {
      readonly kind: "offer_passkey";
      readonly made: boolean;
      readonly tabOnly: boolean;
      readonly add: () => Promise<AddOutcome>;
      readonly skip: () => void;
    }
  | {
      readonly kind: "locked";
      readonly unlock: (typed: string) => Promise<UnlockOutcome>;
      readonly lost?: () => void;
    }
  | {
      readonly kind: "ready";
      readonly conversations: Conversations;
      readonly names: (chatId: string) => Promise<Partner | null>;
      readonly openWith: string | null;
      readonly newKey: () => void;
      readonly oldKey: (typed: string) => Promise<"unlocked" | "wrong_key" | "failed">;
      /** Present once the member's own space holds a copy of their keys: it reads that copy with a recovery key. */
      readonly fromSpace?: (typed: string) => Promise<"unlocked" | "wrong_key" | "failed">;
      /** Their space could keep a copy, but this sign-in may not write one: signing in to unset.sh again lets it. */
      readonly copySignIn?: true;
    }
  | { readonly kind: "open_elsewhere"; readonly useHere: () => void }
  | { readonly kind: "error"; readonly code: ErrorCode };

export type ErrorCode =
  | "ticket_refused"
  | "passkey_refused"
  | "busy"
  | "rate_limited"
  | "unavailable"
  | "keys_unavailable"
  | "sync_timeout"
  | "setup_failed"
  | "session_refused"
  | "tab_lock_unavailable"
  | "no_shell";
