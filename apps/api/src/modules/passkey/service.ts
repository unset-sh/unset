// What the passkey routes call: the member's passkeys and security keys over Better Auth's passkey plugin, implemented
// by src/adapters/auth/passkeys.ts `createPasskeys`. No Elysia here: the controller (./index.ts) turns each outcome
// into an HTTP answer. Every call acts for the session its headers carry, and only on that member's own passkeys.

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

export type PasskeysPort = {
  list(headers: Headers): Promise<{ ok: true; passkeys: PasskeySummary[] } | { ok: false; reason: "no_session" }>;
  /** Starts adding a passkey; `userName` is how the member's authenticator will label the account (their handle). */
  startRegistration(
    headers: Headers,
    userName: string | undefined,
  ): Promise<{ ok: true; registration: Registration } | { ok: false; reason: "no_session" | "sign_in_again" }>;
  /**
   * `sign_in_again`: the session is older than a day (Better Auth's `freshAge`), so adding a passkey needs a fresh
   * sign-in. `ceremony_expired`: the registration was not started, was used already or ran out of time. `refused`: the
   * authenticator's answer did not verify, or the key cannot verify its user.
   */
  finishRegistration(
    headers: Headers,
    answer: { readonly ceremony: string; readonly response: Record<string, unknown>; readonly name?: string },
  ): Promise<
    | { ok: true; passkey: PasskeySummary }
    | { ok: false; reason: "no_session" | "sign_in_again" | "ceremony_expired" | "refused" }
  >;
  /**
   * `sign_in_again`: the session started more than a day ago (`SESSION_FRESH_AGE_S`), the same window as adding one.
   * `not_found`: no passkey of this member has that id, whether or not another member's does.
   */
  rename(
    headers: Headers,
    id: string,
    name: string,
  ): Promise<{ ok: true; passkey: PasskeySummary } | { ok: false; reason: "not_found" | "sign_in_again" }>;
  /** `not_found` and `sign_in_again` mean the same as on `rename`. */
  remove(headers: Headers, id: string): Promise<"ok" | "not_found" | "sign_in_again">;
};
