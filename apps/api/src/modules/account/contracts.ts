// What the account route calls: deleting the caller's unset.sh account over Better Auth, implemented by
// src/libs/auth/accounts.ts `createAccounts`. No Elysia here: the controller (./index.ts) answers each outcome.

import type { MemberExport } from "./export.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { SessionSummary } from "../session/contracts.ts";

/**
 * The caller's data export (modules/account/export.ts `exportMember`), with their signed-in browsers as the route has
 * just read them; throws when a store cannot answer. Once `leaving` aborts, their own spaces are read no further.
 */
export type ExportPort = (
  did: Did,
  headers: Headers,
  signedIn: readonly SessionSummary[],
  leaving: AbortSignal,
) => Promise<MemberExport | "no_session" | "sign_in_again">;

/**
 * `no_session`: no live session. `session_ended`: their records were to go, but their grant is gone; they reconnect
 * first, and nothing was deleted. `records_failed`: their PDS did not clear their records, and nothing on unset.sh was
 * deleted. `records_refused`: the same, because this sign-in may not delete them, so trying again does not help. `deletion_changed`: the
 * records were to stay, but a deletion that takes them has begun meanwhile, and nothing on unset.sh was deleted.
 * `failed`: the erasure could not be put on record, and nothing on unset.sh was deleted. `unfinished`: it is on
 * record and the member is signed out everywhere, but a step did not finish (modules/account/erasure.ts); the retry
 * finishes it without them. `ok_records_left` and `unfinished_records_left`: the same as without, but some records on
 * PDSs stay, which no sign-in of ours may delete.
 */
export type DeleteOutcome =
  | "ok"
  | "ok_records_left"
  | "unfinished"
  | "unfinished_records_left"
  | "no_session"
  | "session_ended"
  | "records_failed"
  | "records_refused"
  | "deletion_changed"
  | "failed";

/**
 * Deletes every record Unset wrote on the member's own PDS, the requests and notices in others' inboxes included
 * (libs/atproto/pds/space-repo.ts `createMemberRecordsCleanup`). `session_ended`: their grant is gone, so nothing could be deleted there.
 * `refused`: their PDS does not let this sign-in delete something that a new one may. `left`: everything went but what no
 * sign-in of ours may delete, in so many places; that says nothing of what it is.
 * It starts no further call once `stop` aborts. `leaving` is called, and waited for, before it deletes what says where such
 * a record is: a try after this one could not find it, and would answer `ok`. `starting` is called, and waited for, before
 * it asks for the first delete; when it throws, nothing is deleted. `unfinished` is told why a try is `failed`, unless
 * `stop` ended it: what kind of reason, and as count how many of the member's own spaces it had finished.
 */
export type MemberRecordsPort = (
  did: Did,
  stop?: AbortSignal,
  leaving?: () => Promise<void>,
  starting?: () => Promise<void>,
  unfinished?: (why: { readonly reason: string; readonly count: number }) => void,
) => Promise<"ok" | { readonly left: number } | "session_ended" | "refused" | "failed">;

/**
 * What a deletion goes ahead with: the member's confirmation, or a deletion request that has waited, as it is kept.
 * `lost`: whether the request's turn is lost: another copy may take a cancel then, so nothing more is deleted before the
 * deletion has begun. `begun`: an earlier one began on the member's own server and stopped there.
 */
export type DeletionClaim = {
  readonly begun: boolean;
  /** Whether a deletion has begun by now, while no other for the account runs. */
  readonly begunSince: () => Promise<boolean>;
  readonly request?: string;
  readonly lost?: AbortSignal;
  /**
   * Puts on record that the deletion has begun, and with it that the member's records are to go, before the first step
   * that cannot be undone. That can't be cancelled and never lapses, so the next try knows what to go on with. Answers
   * the request as it is kept from then on. Null when a cancel came first. Asking again changes nothing.
   */
  readonly commit: () => Promise<{ readonly request: string | undefined } | null>;
};

export type AccountsPort = {
  /**
   * Deletes the account the session belongs to, and everything unset.sh keeps about its member. It checks no
   * confirmation itself: its one caller, the account route, passes `PasskeysPort.takeStepUp` first. `clearRecords` runs before
   * anything on unset.sh is deleted, for the session's member and while nobody can sign in to the account. With a request
   * in `claim` the deletion begins only while that is still kept, and uses it up as it begins; else it is `failed`. The
   * claim is committed before `clearRecords` deletes anything, so no cancel is answered once a record may be gone.
   */
  delete(headers: Headers, clearRecords: MemberRecordsPort | undefined, claim: DeletionClaim): Promise<DeleteOutcome>;
};

/** How long a deletion request waits before it can be used, so the member's other browsers can see it and cancel it. */
export const DELETE_WAIT_S = 72 * 60 * 60;
/** How long a request stays usable once its wait is over; after that it lapses. */
export const DELETE_WINDOW_S = 7 * 24 * 60 * 60;
/**
 * How long a deletion that began with a request can be finished by signing in again, without a confirmation: 30 days,
 * and only while the member's ways to confirm are those of when it began.
 */
export const SIGN_IN_FINISHES_S = 30 * 24 * 60 * 60;

/** A request to delete the account without a confirmation: which one, made, usable from, and lapsing at. */
export type DeletionRequest = {
  readonly id: string;
  readonly requestedAt: Date;
  readonly deletableFrom: Date;
  readonly expiresAt: Date;
};

/**
 * A deletion that started on the member's records and stopped before the account: only the member can finish it, and
 * nobody can cancel it. `signInUntil`: until when a fresh sign-in is enough for that; null when it takes what every
 * deletion does.
 */
export type BegunDeletion = { readonly at: Date; readonly signInUntil: Date | null };

export type RequestRefusal = "no_session" | "sign_in_again" | "not_needed";
export type CheckRefusal = "no_session" | "none" | "waiting" | "sign_in_again";

/**
 * Deleting the account for a member who has a way to confirm and can no longer use it (libs/auth/deletion-requests.ts).
 * Someone else holding their sign-in could ask too, so the wait, the notice to their other browsers and the cancel are
 * the guard.
 */
export type DeletionRequestsPort = {
  /** The caller's pending request, null once it is used, cancelled or lapsed, and their deletion that has begun. */
  current(
    headers: Headers,
  ): Promise<{ readonly request: DeletionRequest | null; readonly begun: BegunDeletion | null } | "no_session">;
  /**
   * Asks to delete. Needs a session signed in within ten minutes (`sign_in_again`) of a member who has a way to confirm
   * and has not just used it (`not_needed`: they can delete now, as they can while a sign-in finishes one that has
   * begun). A pending request answers as it is, `created: false`.
   */
  request(
    headers: Headers,
  ): Promise<{ ok: true; created: boolean; request: DeletionRequest } | { ok: false; reason: RequestRefusal }>;
  /**
   * Cancels the request `id`, from any of the member's sessions; it waits for a deletion under way to end. `not_found`
   * once another is pending, or none: a page opened before then cannot cancel what it did not show. `begun`: the
   * deletion has begun, whether or not it finished. After `ok` no deletion begins with it.
   */
  cancel(headers: Headers, id: string): Promise<"ok" | "no_session" | "not_found" | "begun">;
  /**
   * Runs the deletion `work` when the request lets this session delete: past its wait, not lapsed (`waiting`, `none`),
   * or begun and still to be finished by a sign-in (`BegunDeletion`), and the session signed in within ten minutes
   * (`sign_in_again`). `work` gets the request to begin the deletion with
   * (`AccountsPort.delete`). It stays until then, so a deletion that never began can be tried again. `email`: the member's proven
   * security address, read before the deletion.
   */
  deleteWith<T>(
    headers: Headers,
    work: (claim: DeletionClaim) => Promise<T>,
  ): Promise<{ ok: true; email: string | null; result: T } | { ok: false; reason: CheckRefusal }>;
  /** What a deletion goes ahead with that the caller confirmed just now, or that needs no confirmation. */
  confirmed(headers: Headers): Promise<DeletionClaim | "no_session">;
  /** Tells `email` the account was deleted or, not `finished`, that it goes. Keeps no copy of it. */
  tellDeleted(email: string, finished: boolean): Promise<void>;
};

/**
 * What deleting the account removes and what stays, as the account page lists it. Keyed by the data export's sections
 * (modules/account/held.ts), plus the grant and the member's own PDS account.
 */
export const DELETION_LIST = {
  deleted: {
    account: "Your unset account and its security email",
    signIns: "Your signed-in browsers",
    passkeys: "Your passkeys, authenticator app and backup codes",
    agentConsents: "The agents you connected",
    notifications: "Your notifications",
    notificationEvents: "Which events you were notified of",
    notificationSettings: "Our copy of which notifications you hide",
    searchAndAi: "Your Search and AI choices",
    newMemberLimits: "Your new-member limits",
    chat: "Your Messages account, which is closed for good",
    chatServer: "Your devices and encrypted history on the chat server",
    communities: "unset's access to the communities you joined through it, given up within 24 hours",
    removals: "Removals and blocks your account provider hasn't taken yet",
    plugins: "What your plugins stored with unset",
    grant: "unset's permission to use your account",
  },
  kept: {
    pdsAccount: "Your main account, handle and password, with your account provider",
    spaces: "Your page, cards, pictures, follows and friends there, unless you also delete what unset saved",
    notices: "Notices unset left there for people you no longer follow, or who no longer follow you",
  },
} as const;

/** The member being erased. The user and session ids are Better Auth's and never leave the API. */
export type ErasedMember = {
  readonly userId: string;
  readonly did: Did;
  /** Every session the member has, so rows keyed by a session id go too. */
  readonly sessionIds: readonly string[];
  /** The erasure already on record (the retry runs it), so it is not begun again and keeps its kind and start. */
  readonly erasure?: ErasureId;
  /** The deletion request it begins with, used up in the same step (`DeletionClaim`). */
  readonly request?: string;
};

/** Names one erasure of a DID: when it began, as Postgres wrote it. One begun again, or later, has another. */
export type ErasureId = string;
