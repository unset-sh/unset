// What web needs from the member's account: signing in and out, who a session belongs to, and the profile. Routes see
// this contract only; backend/accounts.ts is its one adapter, over backend's internal API. Every refusal is a catalog code a
// page may show, so no backend word reaches a route.
import type { ErrorCode } from "../../errors/index.ts";
import type { Surface } from "../../card-surface.ts";
import type { CardLayout } from "../../card-board/layout.ts";

/** Unset's session transport contract, also published by the API: RFC 6750 §2.1 characters, 1–1024 bytes.
 * This checks transport only; the API decides authenticity. */
export const isSessionToken = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 1024 && /^[A-Za-z0-9._~+/-]+=*$/.test(value);

/** A member's own profile, as the profile page shows it. `handle` only when it verifies both ways. */
export type Profile = {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
};

/** One markdown card on a public page. The text is the document source; `layout` is its place on the page's grid. */
export type PublicDocument = { readonly text: string; readonly layout?: CardLayout };

/** One markdown card the owner can save, with the CID the editor opened, its place on the grid and its surface. */
export type OwnedDocument = {
  readonly rkey: string;
  readonly cid: string;
  readonly text: string;
  readonly layout?: CardLayout;
  readonly surface?: Surface;
};

/**
 * One card in a save, in the page's reading order. An edit with an empty rkey and CID creates the card; an absent
 * layout or surface keeps the stored one. A place only orders and lays out a saved card, without its words. A delete
 * names the CID it opened.
 */
export type DocumentDraft =
  | {
      readonly rkey: string;
      readonly cid: string;
      readonly text: string;
      readonly layout?: CardLayout;
      readonly surface?: Surface;
    }
  | { readonly rkey: string; readonly cid: string; readonly place: true; readonly layout?: CardLayout }
  | { readonly rkey: string; readonly cid: string; readonly delete: true };

export type DocumentSave = {
  readonly saved: readonly { readonly rkey: string; readonly cid: string; readonly index: number }[];
  readonly deleted: readonly { readonly rkey: string; readonly index: number }[];
  /** Changed since the editor opened it, or a commit that may have landed: reload before saving again. */
  readonly conflicts: readonly { readonly rkey: string; readonly index: number }[];
  readonly refused: readonly { readonly rkey: string; readonly code: string; readonly index: number }[];
  /** Not written; saving again is safe. A new card's rkey is empty in every list but `saved`. */
  readonly unsaved: readonly { readonly rkey: string; readonly index: number }[];
  readonly stopped?: "pds_unreachable" | "session_ended" | "scope_missing";
};

/** Who sees a member's profile: everyone, signed-in members, or only them. */
export type Visibility = "public" | "signed-in" | "owner-only";

/** A passkey or security key, as the Security page lists it. */
export type Passkey = {
  readonly id: string;
  readonly name?: string;
  /** Who made the authenticator, when its model is known. */
  readonly provider?: string;
  /** Kept in a password manager that syncs it between the member's devices. */
  readonly synced: boolean;
  readonly createdAt: string;
};

/**
 * A started registration: `options` for the browser's `navigator.credentials.create`, and `ceremony`, which binds its
 * answer to this start. Web keeps `ceremony` in an HttpOnly cookie, never in the page.
 */
export type PasskeyRegistration = { readonly options: Record<string, unknown>; readonly ceremony: string };

/** One inbox entry, as the bell and the notifications page show it. No text the member typed. */
export type NotificationEntry = {
  readonly id: string;
  readonly reason: string;
  readonly topic: string | null;
  readonly sentAt: string;
  readonly seen: boolean;
};

/** The newest page of the inbox. `count` is how many are unseen, capped at 10. `more` means older entries exist. */
export type NotificationPage = {
  readonly entries: readonly NotificationEntry[];
  readonly count: number;
  readonly more: boolean;
};

/** One of the member's signed-in browsers, as the Devices page lists it. */
export type Device = {
  readonly id: string;
  /** The browser this page is open in. */
  readonly current: boolean;
  /** The browser's own User-Agent at sign-in, when it sent one; the page shows a short label made from it. */
  readonly userAgent?: string;
  readonly createdAt: string;
  /** Within a day: backend renews a session on its first use each day. */
  readonly lastActiveAt: string;
};

/** The profile fields a member edits. */
export type ProfileField = "displayName" | "description";

/** A change to the profile: each field named is set, and an empty one removed; at least one is named. */
export type ProfileEdit = { readonly [F in ProfileField]?: string };

/**
 * A refusal: the code a page shows, whether the session is gone (the cookie is cleared and the member signs in), and
 * for a refused profile edit, the field it was about.
 */
export type Refusal = {
  readonly ok: false;
  readonly code: ErrorCode;
  readonly sessionEnded?: true;
  readonly field?: ProfileField;
};

export type Accounts = {
  /** The authoritative public OAuth registration document, already JSON; no browser credentials are sent. */
  oauthClientMetadata(deadline: AbortSignal): Promise<string>;
  /** The authorization server's URL for `handle`, bound to this browser's `nonce`. */
  startSignIn(handle: string, nonce: string, deadline: AbortSignal): Promise<{ ok: true; url: string } | Refusal>;
  /**
   * The opaque token and expiry for the callback's `query`, when `nonce` is the one the sign-in started with.
   * `userAgent`: the member's browser's, kept with the session so the Devices page can name it.
   */
  completeSignIn(
    query: string,
    nonce: string,
    userAgent: string | null,
    deadline: AbortSignal,
  ): Promise<{ ok: true; token: string; expiresAt: string } | Refusal>;
  /** Ends this session only; `ended` when there was none to end. */
  signOut(token: string, deadline: AbortSignal): Promise<"ok" | "ended" | Refusal>;
  /** The DID of a live session and when it ends unless used again, or null for none. Throws an AppError when backend
   * cannot answer. */
  memberOf(token: string, deadline: AbortSignal): Promise<{ did: string; expiresAt: string } | null>;
  profile(token: string, deadline: AbortSignal): Promise<{ ok: true; profile: Profile } | Refusal>;
  /** A public profile for a DID or handle, and the markdown cards on its public page. No session. */
  publicProfile(
    actor: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; profile: Profile; documents: readonly PublicDocument[] } | Refusal>;
  editProfile(
    token: string,
    edit: ProfileEdit,
    deadline: AbortSignal,
  ): Promise<{ ok: true; profile: Profile } | Refusal>;
  /** The member's markdown cards, including ones a public page would hide. */
  ownDocuments(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; documents: readonly OwnedDocument[] } | Refusal>;
  /**
   * Writes changed cards, new cards (an empty rkey) and deletes, and the page's order and layouts, in one commit. The
   * answer's rkey and CID replace the draft's.
   */
  saveDocuments(
    token: string,
    documents: readonly DocumentDraft[],
    deadline: AbortSignal,
  ): Promise<{ ok: true; save: DocumentSave } | Refusal>;
  /** Who sees the member's profile, as their main page chooses it. */
  visibility(token: string, deadline: AbortSignal): Promise<{ ok: true; visibility: Visibility } | Refusal>;
  setVisibility(
    token: string,
    visibility: Visibility,
    deadline: AbortSignal,
  ): Promise<{ ok: true; visibility: Visibility } | Refusal>;
  passkeys(token: string, deadline: AbortSignal): Promise<{ ok: true; passkeys: Passkey[] } | Refusal>;
  /** Starts adding a passkey. Refused with `security.sign_in_again` when the sign-in is more than a day old. */
  startPasskey(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; registration: PasskeyRegistration } | Refusal>;
  /** Finishes it with the authenticator's answer, WebAuthn's `RegistrationResponseJSON`, checked by backend. */
  addPasskey(
    token: string,
    answer: { readonly ceremony: string; readonly response: Record<string, unknown>; readonly name?: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true; passkey: Passkey } | Refusal>;
  renamePasskey(
    token: string,
    id: string,
    name: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; passkey: Passkey } | Refusal>;
  removePasskey(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** The member's signed-in browsers, newest first. Refused with `devices.sign_in_again` after a day. */
  devices(token: string, deadline: AbortSignal): Promise<{ ok: true; devices: Device[] } | Refusal>;
  /** Signs out another of the member's browsers; this one signs out with `signOut` instead. */
  endDevice(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** The caller's notifications, newest first, at most `limit`. */
  notifications(
    token: string,
    deadline: AbortSignal,
    limit: number,
  ): Promise<{ ok: true; list: NotificationPage } | Refusal>;
  /** Marks the inbox seen up to `upTo`. An id this browser may not see marks nothing. */
  markNotificationsSeen(token: string, deadline: AbortSignal, upTo: string): Promise<{ ok: true } | Refusal>;
  /** Deletes the named entries this browser may see. */
  dismissNotifications(token: string, deadline: AbortSignal, ids: readonly string[]): Promise<{ ok: true } | Refusal>;
  /** Deletes every visible entry sent no later than `upTo`. */
  dismissNotificationsUpTo(token: string, deadline: AbortSignal, upTo: string): Promise<{ ok: true } | Refusal>;
};
