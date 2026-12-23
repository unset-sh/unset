// The member's atproto grant, as sign-in and sign-out use it: start an authorization, complete it, and end it. It is the
// one thing the Better Auth `atproto` plugin (src/libs/auth/) knows of the OAuth client, so the plugin holds no
// @atproto type and this file holds no Better Auth one.
import { createHash, timingSafeEqual } from "node:crypto";
import { type Did, identityErrorIn, parseDid, parseHandle } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import type { createOAuthClient, NewGrant, SavedSession } from "./oauth-client.ts";
import type { Admission, Replaceable } from "../../postgres/oauth-stores.ts";
import type { ReplacedGrant, ReplacedGrantStore } from "../../postgres/replaced-grants.ts";
import { withRevokeTimeout } from "./revoke-timeout.ts";
import type { Retired } from "./sign-in-lock.ts";
import {
  type AuthorizeFailure,
  authorize,
  type CallbackFailure,
  completeAuthorization,
  endNewGrant,
  identityReason,
} from "./sign-in.ts";

type Client = Awaited<ReturnType<typeof createOAuthClient>>["client"];

/**
 * What binds a sign-in to the browser that started it: a nonce web makes, keeps in that browser's cookie and sends
 * with both the start and the callback (32 random bytes, base64url). It travels as the library's appState, which the
 * library keeps sealed in its state store and never sends to the authorization server.
 */
export const BROWSER_NONCE = /^[A-Za-z0-9_-]{43}$/;

/** Names the browser that holds `nonce`, without telling the nonce. */
export const browserKey = (nonce: string): string =>
  `sign-in-browser:${createHash("sha256").update(nonce).digest("hex")}`;

/**
 * What a sign-in seals in the library's appState: the browser's nonce and the DID the typed handle named, so the
 * callback accepts only that browser and only that account. A new account has no DID yet: null takes the account the
 * server made, still only for that browser. `attempt` names this sign-in among the browser's (auth/sign-in-attempts.ts);
 * one an earlier release began has none. `startedAt` is when it started, by Postgres's clock. `from`: the session it was
 * asked from, by a member who signs in again, which has to be there still. `session`: a signed-in member reconnects, and
 * it is the id of the session that asked, the only one the callback may go on with.
 */
type SignInState = Asked & { readonly nonce: string; readonly did: Did | null };
/** What the callback's `enter` is told of the sign-in it completes. */
export type Asked = Begun & { readonly session?: string };
/** How a sign-in began (auth/sign-in-attempts.ts `begin`), and the session it was asked from, if from one. */
export type Begun = { readonly attempt?: string; readonly startedAt?: string; readonly from?: string };

/** A sign-in's version, and a reconnect's own, which a release that knows no reconnect refuses instead of signing in. */
const [SIGN_IN, RECONNECT] = [1, 2];
const sealState = (state: SignInState): string =>
  JSON.stringify({ v: state.session === undefined ? SIGN_IN : RECONNECT, ...state });

/** The state `sealState` wrote, or null for anything else (an older sign-in's fixed value included). */
function openState(text: string | null): SignInState | null {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, nonce, did, attempt, startedAt, from, session } = value as Record<string, unknown>;
  if (typeof nonce !== "string" || !BROWSER_NONCE.test(nonce)) return null;
  if (attempt !== undefined && typeof attempt !== "string") return null;
  if (startedAt !== undefined && typeof startedAt !== "string") return null;
  if (from !== undefined && typeof from !== "string") return null;
  const state = {
    nonce,
    ...(attempt === undefined ? {} : { attempt }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(from === undefined ? {} : { from }),
  };
  if (did === null) return v === SIGN_IN && session === undefined ? { ...state, did } : null;
  const parsed = typeof did === "string" ? parseDid(did) : null;
  if (parsed === null) return null;
  if (v === SIGN_IN && session === undefined) return { ...state, did: parsed };
  return v === RECONNECT && typeof session === "string" && session !== "" ? { ...state, did: parsed, session } : null;
}

/** Equal nonces, compared in constant time. */
function sameNonce(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

export type StartResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: AuthorizeFailure | "sign_up_closed" | "already_signed_in" };
/** What the member's PDS says of private spaces, asked with the new grant (pds/private-space-check.ts). */
export type SpacesAnswer = "allowed" | "not_allowed" | "unsupported" | "unavailable";
export type FinishFailure =
  | CallbackFailure
  | "scope_missing"
  | "spaces_unsupported"
  | "state_mismatch"
  | "account_mismatch"
  | "deleting"
  | "other_account"
  | "replaced";
/**
 * What a sign-in gave its browser, the id of the session that is or that stayed, and how to take it back when the
 * sign-in fails after all. `replaced`: whether the browser has started another or signed out since, asked when the grant
 * was refused.
 */
export type Admitted<T> = {
  readonly result: T;
  readonly session: string;
  readonly undo: () => Promise<void>;
  readonly replaced?: () => Promise<boolean>;
};
/** Whether an account lets its member in: `admit` makes the browser's session. */
export type Entry<T> = { readonly ok: true; readonly admit: () => Promise<Admitted<T> | EntryRefused> } | EntryRefused;
/**
 * `expired`: the session that asked to reconnect or to sign in again is over, or is not this browser's, or the account
 * was deleted since the sign-in started. `replaced`: the browser has started another sign-in or signed out since.
 */
export type EntryRefusal = "failed" | "deleting" | "other_account" | "expired" | "replaced";
export type EntryRefused = { readonly ok: false; readonly reason: EntryRefusal };
/**
 * Prepares the account of `did`, or refuses it. `admit` runs right before the grant is stored and can still refuse, with
 * nothing made. A session that reconnects stays the browser's.
 */
export type Enter<T> = (did: Did, asked: Asked) => Promise<Entry<T>>;
export type FinishResult<T> =
  { readonly ok: true; readonly result: T } | { readonly ok: false; readonly reason: FinishFailure };

export type Grant = {
  /** The authorization server's URL for `handle`, where web sends the browser, bound to `nonce` (BROWSER_NONCE). */
  start(handle: string, nonce: string, deadline: AbortSignal, begun?: Begun): Promise<StartResult>;
  /**
   * The same for a member who is signed in and whose grant ended: `session` is the id of the session that asks, and the
   * callback hands it to `enter`.
   */
  reconnect(did: Did, nonce: string, session: string, deadline: AbortSignal, begun?: Begun): Promise<StartResult>;
  /** The sign-up server's account creation page (prompt=create), bound to `nonce`; `sign_up_closed` without one. */
  create(nonce: string, deadline: AbortSignal, begun?: Begun): Promise<StartResult>;
  /**
   * Completes a sign-in: checks the answer, asks `enter` to prepare the account of the DID the server vouched for or to
   * refuse it, lets the `admit` it gives make the browser's session, and stores the new grant. Everything that can refuse or fail comes before the account's stored grant is replaced, and
   * that one is ended last, so a sign-in that fails leaves the member's other browsers as they were and ends the new
   * grant alone. It is refused for another browser than the one holding `nonce`, and for one that has none (empty): that
   * ends the sign-in too, as its answer went where the server sent the member and is not to be used anywhere else. So is
   * another account than the handle named, and a grant without private spaces. It holds the account's lock from before
   * `enter` until both are stored (sign-in-lock.ts `during`), so no sign-out can end the grant in between.
   */
  finish<T>(query: URLSearchParams, nonce: string, enter: Enter<T>): Promise<FinishResult<T>>;
  /**
   * Under the account's lock, takes the grant out of use when `remaining` counts no live session of `did` and it is still
   * stored, so two browsers signing out at once end it once; then ends it at its server. One the server does not end is
   * left to `endReplaced`, and so is one that does not open. When the lock is lost, or the lock or the count fails, this
   * throws and the grant stays: other sessions may still use it, and the session sweep finds it again when none does.
   */
  endIfLast(did: Did, remaining: () => Promise<number>, deadline: AbortSignal): Promise<void>;
  /**
   * For an account that goes: ends the grant and those that still wait for their end, and keeps none of them, whether
   * their servers ended them or not. The member's browsers stay signed in. Throws when one may be left, or a newer one is
   * stored by then.
   */
  end(did: Did, deadline: AbortSignal): Promise<void>;
  /** The hourly cleanup of the grants no longer in use whose server has not ended them; answers for how many it ended or gave up. */
  endReplaced(deadline: AbortSignal): Promise<number>;
};

/** The sign-in lock's scopes (sign-in-lock.ts), whose `tokenSets` and `requestLock` the client was built with. */
export type SignInScopes = {
  readonly during: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly stored: (did: string) => Promise<Replaceable<SavedSession> | undefined>;
  readonly replace: (
    did: string,
    old: Replaceable<SavedSession> | undefined,
    value: SavedSession,
    admission: Admission,
  ) => Promise<boolean>;
  readonly retire: (did: string) => Promise<Retired<SavedSession> | undefined>;
  readonly exclusive: <T>(did: string, fn: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  readonly ending: (did: string, fn: () => Promise<void>) => Promise<void>;
  readonly stillHeld: () => Promise<boolean>;
};

export type GrantOptions = {
  readonly client: Pick<Client, "authorize">;
  /** The `appState` of a sign-in under way, which stays under way; undefined when there is none. */
  readonly pending: (state: string) => Promise<string | undefined>;
  /** Ends a sign-in under way, whose state nobody can finish it with any more. */
  readonly abandon: (state: string) => Promise<unknown>;
  /** Completes an authorization, spending its state, and stores nothing (oauth-client.ts). */
  readonly exchange: (query: URLSearchParams) => Promise<NewGrant>;
  /** Ends a token set no longer in use at its server; throws when the server did not say that it did. */
  readonly endSaved: (did: Did, saved: SavedSession) => Promise<void>;
  readonly replaced: ReplacedGrantStore<SavedSession>;
  readonly askForSpaces: (grant: NewGrant, did: Did) => Promise<SpacesAnswer>;
  readonly scopes: SignInScopes;
  /**
   * identity.ts `resolve`, so the callback knows which account the typed handle named; throws an IdentityError, once
   * `signal` aborts too.
   */
  readonly resolveHandle: (handle: string, options: { readonly signal: AbortSignal }) => Promise<{ readonly did: Did }>;
  /** Where a new member creates their account (config SIGN_UP_SERVER); undefined leaves sign-up closed. */
  readonly signUpServer?: string | undefined;
  readonly log: Logger;
};

/** How long one server gets to end a grant. */
const END_OLD_MS = 5_000;
/** Grants an account's deletion asks for at once: as many as one account has waiting (oauth-stores.ts). */
const ENDED_AT_ONCE = 5;
/** Grants one cleanup asks for. */
const REPLACED_PER_RUN = 50;

const className = (cause: unknown): string => (cause instanceof Error && cause.name !== "" ? cause.name : "Error");

export function createGrant(options: GrantOptions): Grant {
  const { client, log } = options;
  const warn = (event: "oauth.revoke_failed" | "oauth.callback_failed") => (cause: unknown) =>
    log.warn(event, { kind: className(cause) });

  /** Ends one grant that is out of use at its server, then forgets it. False when it stays on record. */
  async function endOne(old: ReplacedGrant<SavedSession>, deadline: AbortSignal): Promise<boolean> {
    try {
      const limit = AbortSignal.any([deadline, AbortSignal.timeout(END_OLD_MS)]);
      await withRevokeTimeout(options.endSaved(old.did, await old.open()), limit);
      await options.replaced.ended(old.id);
      return true;
    } catch (cause) {
      warn("oauth.revoke_failed")(cause);
      return false;
    }
  }

  async function end(did: Did, deadline: AbortSignal): Promise<void> {
    await options.scopes.ending(did, async () => {
      await options.scopes.retire(did);
    });
    // They go from here also when their server is away, or when they do not open. Those past their time are not asked for.
    await options.replaced.giveUp();
    const olds = await options.replaced.of(did);
    await Promise.all(
      olds.map(async (old, at) => {
        if (at >= ENDED_AT_ONCE || !(await endOne(old, deadline))) await options.replaced.ended(old.id);
      }),
    );
  }

  /** Why the new grant may not take the place of the stored one. */
  async function refusalOf(state: SignInState, did: Did, grant: NewGrant): Promise<FinishFailure | undefined> {
    // The server's own chooser lets a member switch to another account than the one they typed.
    if (state.did !== null && did !== state.did) return "account_mismatch";
    const spaces = await options.askForSpaces(grant, did);
    if (spaces === "allowed") return undefined;
    if (spaces === "not_allowed") return "scope_missing";
    return spaces === "unsupported" ? "spaces_unsupported" : "pds_unreachable";
  }

  /**
   * Makes the browser's session, then stores the new grant: until then the member's other browsers use the old one, and
   * a failure leaves it, or nothing on an account's first sign-in.
   */
  async function keep<T>(
    did: Did,
    grant: NewGrant,
    state: SignInState,
    enter: Enter<T>,
  ): Promise<{ ok: true; result: T } | { ok: false; reason: EntryRefusal }> {
    let known = true;
    let replaced: Admitted<T>["replaced"];
    const undoing: (() => Promise<void>)[] = [() => endNewGrant(grant, log)];
    try {
      const old = await options.scopes.stored(did);
      const entry = await enter(did, state);
      if (!entry.ok) {
        await endNewGrant(grant, log);
        return entry;
      }
      const admitted = await entry.admit();
      if ("reason" in admitted) {
        await endNewGrant(grant, log);
        return admitted;
      }
      undoing.push(admitted.undo);
      replaced = admitted.replaced;
      const saved = grant.saved();
      known = false;
      // The browser can have started another sign-in or signed out since it was admitted, so the write asks again.
      const stored = await options.scopes.replace(did, old, saved, {
        browser: browserKey(state.nonce),
        attempt: state.attempt,
        session: admitted.session,
      });
      known = true;
      if (!stored) throw new Error("not stored");
      return { ok: true, result: admitted.result };
    } catch (cause) {
      warn("oauth.callback_failed")(cause);
      // Either grant may be the stored one when the write's end is not known, so neither is ended then.
      for (const undo of undoing.slice(known ? 0 : 1).reverse()) await undo().catch(warn("oauth.callback_failed"));
      const overtaken = await replaced?.().catch(warn("oauth.callback_failed"));
      return { ok: false, reason: overtaken === true ? "replaced" : "failed" };
    }
  }

  /** A callback, in the order of docs/libs.md, "Sign-in lock". */
  async function complete<T>(query: URLSearchParams, nonce: string, enter: Enter<T>) {
    const refuse = (reason: FinishFailure, kind: string = reason) => {
      log.warn("oauth.callback_failed", { kind });
      return { ok: false, reason } as const;
    };
    const key = query.get("state") ?? "";
    const appState = await options.pending(key);
    if (appState === undefined) return { ok: false, reason: "expired" } as const;
    const state = openState(appState);
    if (state === null || !BROWSER_NONCE.test(nonce) || !sameNonce(state.nonce, nonce)) {
      await options.abandon(key);
      return refuse("state_mismatch", "app_state");
    }

    const result = await completeAuthorization(options.exchange, query, log);
    if (!result.ok) {
      // A refusal the server explains (consent denied, a page needed) is a failed sign-in.
      return { ok: false, reason: result.reason === "interaction_required" ? "failed" : result.reason } as const;
    }
    const { did, grant } = result;
    const refusal = await refusalOf(state, did, grant);
    if (refusal !== undefined) {
      await endNewGrant(grant, log);
      return refuse(refusal);
    }
    const kept = await keep(did, grant, state, enter);
    return kept.ok ? ({ ...kept, did } as const) : kept;
  }

  /** Sends the browser to `account`'s authorization server with `state` sealed in the library's store. */
  async function begin(account: string, state: SignInState, deadline: AbortSignal): Promise<StartResult> {
    const result = await authorize(client, account, { appState: sealState(state), deadline, log });
    return result.ok ? { ok: true, url: result.url.href } : result;
  }

  return {
    async start(handle, nonce, deadline, begun) {
      if (!BROWSER_NONCE.test(nonce)) throw new RangeError("grant.start: the nonce is not 32 bytes of base64url");
      // Resolved here as well as in the library, from the same answers: the callback refuses any other account the
      // server sends back than the one the handle named.
      // A DID names the account itself: web's "Sign in again" for a member whose sign-in lacks a newer permission.
      const named = parseDid(handle);
      let did: Did;
      if (named !== null) did = named;
      else {
        if (parseHandle(handle) === null) return { ok: false, reason: "handle_not_found" };
        try {
          ({ did } = await options.resolveHandle(handle, { signal: deadline }));
        } catch (error) {
          const known = identityErrorIn(error);
          if (known === undefined) throw error;
          return { ok: false, reason: identityReason(known) };
        }
      }
      return begin(handle, { nonce, did, ...begun }, deadline);
    },
    async reconnect(did, nonce, session, deadline, begun) {
      if (!BROWSER_NONCE.test(nonce)) throw new RangeError("grant.reconnect: the nonce is not 32 bytes of base64url");
      return begin(did, { nonce, did, session, ...begun }, deadline);
    },
    async create(nonce, deadline, begun) {
      if (!BROWSER_NONCE.test(nonce)) throw new RangeError("grant.create: the nonce is not 32 bytes of base64url");
      if (options.signUpServer === undefined) return { ok: false, reason: "sign_up_closed" };
      const appState = sealState({ nonce, did: null, ...begun });
      const result = await authorize(client, options.signUpServer, { appState, prompt: "create", deadline, log });
      return result.ok ? { ok: true, url: result.url.href } : result;
    },
    async finish(query, nonce, enter) {
      const finished = await options.scopes.during(() => complete(query, nonce, enter));
      if (!finished.ok) return finished;
      try {
        // The one it replaced. Any other that waits is the hourly cleanup's, which shares its tries out.
        const olds = await options.replaced.of(finished.did, 1);
        await Promise.all(olds.map((old) => endOne(old, AbortSignal.timeout(END_OLD_MS))));
      } catch (cause) {
        // The hourly cleanup ends them.
        warn("oauth.revoke_failed")(cause);
      }
      return { ok: true, result: finished.result };
    },
    async endIfLast(did, remaining, deadline) {
      let old: Retired<SavedSession> | undefined;
      try {
        old = await options.scopes.exclusive(did, async () => {
          if ((await remaining()) > 0) return undefined;
          // Without the lock the count says nothing: another copy may be signing the member in.
          if (!(await options.scopes.stillHeld())) throw new Error("sign-in lock: lost");
          return options.scopes.retire(did);
        });
      } catch (cause) {
        warn("oauth.revoke_failed")(cause);
        throw cause;
      }
      // Out of the lock, which a server that is slow would keep from the member's next sign-in.
      if (old?.value !== undefined) {
        const { id, value } = old;
        await endOne({ id, did, open: () => Promise.resolve(value) }, deadline);
      }
    },
    end,
    async endReplaced(deadline) {
      // First, so that no server decides how long one is kept.
      const gone = await options.replaced.giveUp();
      const due = await options.replaced.due(REPLACED_PER_RUN);
      const ended = await Promise.all(due.map((old) => endOne(old, deadline)));
      const unopened = await options.replaced.unopened();
      if (unopened > 0) log.warn("oauth.grants_unopened", { count: unopened });
      return gone + ended.filter(Boolean).length;
    },
  };
}
