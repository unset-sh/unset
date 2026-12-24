// What the passkey routes call: the member's passkeys and security keys over Better Auth's passkey plugin, implemented
// by src/libs/auth/passkeys.ts `createPasskeys`. No Elysia here: the controller (./index.ts) turns each outcome
// into an HTTP answer. Every call acts for the session its headers carry, and only on that member's own passkeys.
import type { Gate } from "../confirmation/contracts.ts";

/** A passkey as the member sees it in their settings. Its public key and credential id never leave backend. */
export type PasskeySummary = {
  readonly id: string;
  /** The member's own name for it, when they gave one. */
  readonly name?: string;
  /** Who made the authenticator, when its model is known (Better Auth's `getAuthenticatorName`). */
  readonly provider?: string;
  /** True for a passkey a password manager syncs between devices; false for one bound to one device or key. */
  readonly synced: boolean;
  readonly createdAt: Date;
};

export type Registration = {
  /** The options for `navigator.credentials.create`, as WebAuthn's JSON form; passed on to the browser untouched. */
  readonly options: Record<string, unknown>;
  /** Binds the answer to this registration; web keeps it server-side and hands it back with the answer. */
  readonly ceremony: string;
};

/** Options for `navigator.credentials.get` over the caller's own passkeys, bound to `ceremony` as a registration is. */
export type Assertion = Registration;

/**
 * Whether the caller's session holds a passkey assertion made in the last five minutes. `passkey_missing`: the member
 * has no passkey to assert with.
 */
export type StepUp = "fresh" | "no_session" | "passkey_missing" | "passkey_required";

/**
 * `passkeyOnly`: only an unset.sh passkey assertion counts, for an action no other confirmation may take (deleting chat
 * history).
 */
export type StepUpOptions = { readonly passkeyOnly?: boolean };

/**
 * What a confirmation was asked for, where one made for something else must not do: the page that asked told the member
 * so. Deleting the account can't be undone.
 */
export type ConfirmedFor = "account_deletion";

export type PasskeysPort = {
  readonly stepUp: (headers: Headers, options?: StepUpOptions) => Promise<StepUp>;
  /**
   * The check an action that cannot be undone makes: a confirmation from the last five minutes or, for a member with
   * no way to confirm, a sign-in from the last ten. However long ago the session started. Null when it passes.
   */
  gate(headers: Headers): Promise<"no_session" | "sign_in_again" | "passkey_required" | null>;
  /**
   * `gate` for an action that uses the confirmation up, in one step: no change to the member's ways to confirm comes
   * between the check and the taking. One that is refused uses up nothing. With a `purpose` only a confirmation made for
   * that counts.
   */
  takeStepUp(
    headers: Headers,
    purpose?: ConfirmedFor,
  ): Promise<"no_session" | "sign_in_again" | "passkey_required" | null>;
  /** Starts an assertion with one of the caller's own passkeys; it must verify its user. */
  startAssertion(
    headers: Headers,
  ): Promise<{ ok: true; assertion: Assertion } | { ok: false; reason: "no_session" | "passkey_missing" }>;
  /**
   * Verifies the answer and keeps it against this session for five minutes; no session is made. `ceremony_expired`
   * as for a registration; `refused`: it did not verify, or the passkey is not the caller's. With `chatReset`, it also
   * counts, once and for a minute, for that chat hop's reset ticket (takeChatReset); with a `purpose`, for that too.
   */
  finishAssertion(
    headers: Headers,
    answer: {
      readonly ceremony: string;
      readonly response: Record<string, unknown>;
      readonly chatReset?: string;
      readonly purpose?: ConfirmedFor;
    },
  ): Promise<"ok" | "no_session" | "ceremony_expired" | "refused">;
  /** Uses up this session's assertion made for the chat hop `state`'s reset: true when there was one, unexpired. */
  takeChatReset(headers: Headers, state: string): Promise<boolean>;
  list(headers: Headers): Promise<{ ok: true; passkeys: PasskeySummary[] } | { ok: false; reason: "no_session" }>;
  /** Starts adding a passkey; `userName` is how the member's authenticator will label the account (their handle). */
  startRegistration(
    headers: Headers,
    userName: string | undefined,
  ): Promise<{ ok: true; registration: Registration } | { ok: false; reason: Gate }>;
  /**
   * `sign_in_again`: the session is older than a day (Better Auth's `freshAge`), or, for the member's first passkey,
   * than ten minutes. The rest of `Gate` is the confirmation it asks for. `ceremony_expired`: the registration was not started, was used already or ran out of time. `refused`: the
   * authenticator's answer did not verify, or the key cannot verify its user.
   */
  finishRegistration(
    headers: Headers,
    answer: { readonly ceremony: string; readonly response: Record<string, unknown>; readonly name?: string },
  ): Promise<{ ok: true; passkey: PasskeySummary } | { ok: false; reason: Gate | "ceremony_expired" | "refused" }>;
  /**
   * `sign_in_again`: the session started more than a day ago (`SESSION_FRESH_AGE_S`), the same window as adding one.
   * `passkey_required`: no passkey assertion in the last five minutes; a code confirmation does not count.
   * `not_found`: no passkey of this member has that id, whether or not another member's does.
   */
  rename(
    headers: Headers,
    id: string,
    name: string,
  ): Promise<
    { ok: true; passkey: PasskeySummary } | { ok: false; reason: "not_found" | "sign_in_again" | "passkey_required" }
  >;
  /** `not_found` and `sign_in_again` mean the same as on `rename`; the rest as on `finishRegistration`. */
  remove(headers: Headers, id: string): Promise<"ok" | "not_found" | Exclude<Gate, "no_session">>;
};
