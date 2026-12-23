// The member's atproto grant, as sign-in and sign-out use it: start an authorization, complete it, and end it. It is the
// one thing the Better Auth `atproto` plugin (src/libs/auth/) knows of the OAuth client, so the plugin holds no
// @atproto type and this file holds no Better Auth one.
import { timingSafeEqual } from "node:crypto";
import { type Did, identityErrorIn, parseDid, parseHandle } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import type { createOAuthClient, NewGrant, SavedSession } from "./oauth-client.ts";
import { withRevokeTimeout } from "./revoke-timeout.ts";
import type { Replaced } from "./sign-in-lock.ts";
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

/**
 * What a sign-in seals in the library's appState: the browser's nonce and the DID the typed handle named, so the
 * callback accepts only that browser and only that account. A new account has no DID yet: null takes the account the
 * server made, still only for that browser.
 */
type SignInState = { readonly nonce: string; readonly did: Did | null };

const sealState = (state: SignInState): string => JSON.stringify({ v: 1, nonce: state.nonce, did: state.did });

/** The state `sealState` wrote, or null for anything else (an older sign-in's fixed value included). */
function openState(text: string | null): SignInState | null {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, nonce, did } = value as Record<string, unknown>;
  if (v !== 1 || typeof nonce !== "string" || !BROWSER_NONCE.test(nonce)) return null;
  if (did === null) return { nonce, did: null };
  if (typeof did !== "string") return null;
  const parsed = parseDid(did);
  return parsed === null ? null : { nonce, did: parsed };
}

/** Equal nonces, compared in constant time. */
function sameNonce(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

export type StartResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: AuthorizeFailure | "sign_up_closed" };
/** What the member's PDS says of private spaces, asked with the new grant (pds/private-space-check.ts). */
export type SpacesAnswer = "allowed" | "not_allowed" | "unsupported" | "unavailable";
export type FinishFailure =
  CallbackFailure | "scope_missing" | "spaces_unsupported" | "state_mismatch" | "account_mismatch";
export type FinishResult =
  { readonly ok: true; readonly did: Did } | { readonly ok: false; readonly reason: FinishFailure };

export type Grant = {
  /** The authorization server's URL for `handle`, where web sends the browser, bound to `nonce` (BROWSER_NONCE). */
  start(handle: string, nonce: string, deadline: AbortSignal): Promise<StartResult>;
  /** The sign-up server's account creation page (prompt=create), bound to `nonce`; `sign_up_closed` without one. */
  create(nonce: string, deadline: AbortSignal): Promise<StartResult>;
  /**
   * The DID the server vouched for, with its token set stored, inside `signingIn`. Everything that can refuse comes
   * before the account's stored grant is replaced, so a refusal ends the new grant alone: another browser than the one
   * holding `nonce` (the sign-in stays open for that one), another account than the handle named, and a grant without
   * private spaces.
   */
  finish(query: URLSearchParams, nonce: string): Promise<FinishResult>;
  /**
   * Runs a whole sign-in, from `finish` to its session row. From the moment the new token set is stored it holds the
   * account's lock (sign-in-lock.ts `during`), so a last browser's sign-out cannot revoke that set before its session
   * exists.
   */
  signingIn<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Under the account's lock, ends the grant only when `remaining` counts no other live session of `did`, then runs
   * `afterwards` (a sign-out's delete of its own session row) while still holding the lock, so two browsers signing
   * out at once cannot each count the other and leave the grant behind. When the lock, the count or ending the grant
   * fails, this throws and `afterwards` does not run: other sessions may still ride on the grant, and the session kept
   * is what a second try, or the session sweep, ends it by.
   */
  endIfLast(
    did: Did,
    remaining: () => Promise<number>,
    deadline: AbortSignal,
    afterwards?: () => Promise<void>,
  ): Promise<void>;
  /**
   * Revokes the grant and deletes its token set, which ends every session on it (migration 0006). When the revoke
   * fails or runs out of time, the token set is deleted here; when that also fails, or a newer one is stored by then,
   * this throws.
   */
  end(did: Did, deadline: AbortSignal): Promise<void>;
};

/** The sign-in lock's scopes (sign-in-lock.ts), whose `tokenSets` and `requestLock` the client was built with. */
export type SignInScopes = {
  readonly during: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly replace: (did: string, value: SavedSession) => Promise<Replaced<SavedSession>>;
  readonly exclusive: <T>(did: string, fn: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  readonly ending: (did: string, fn: () => Promise<void>) => Promise<void>;
};

export type GrantOptions = {
  readonly client: Pick<Client, "authorize" | "revoke">;
  /** The `appState` of a sign-in under way, which stays under way; undefined when there is none. */
  readonly pending: (state: string) => Promise<string | undefined>;
  /** Completes an authorization, spending its state, and stores nothing (oauth-client.ts). */
  readonly exchange: (query: URLSearchParams) => Promise<NewGrant>;
  /** Ends a replaced token set at its server. */
  readonly endSaved: (did: Did, saved: SavedSession) => Promise<void>;
  readonly askForSpaces: (grant: NewGrant, did: Did) => Promise<SpacesAnswer>;
  /** Deletes the token set stored for a DID when its ending began (the sign-in lock's `tokenSets.del`). */
  readonly dropTokenSet: (did: Did) => Promise<void>;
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

/** How long a sign-in waits for the server to end the grant it replaced. */
const END_OLD_MS = 5_000;

const className = (cause: unknown): string => (cause instanceof Error && cause.name !== "" ? cause.name : "Error");

export function createGrant(options: GrantOptions): Grant {
  const { client, log } = options;
  const end = (did: Did, deadline: AbortSignal): Promise<void> =>
    options.scopes.ending(did, async () => {
      try {
        // The library's `revoke` calls the revocation endpoint, then deletes the set.
        await withRevokeTimeout(client.revoke(did), deadline);
      } catch (cause) {
        log.warn("oauth.revoke_failed", { kind: className(cause) });
        await options.dropTokenSet(did);
      }
    });
  /** Why the new grant may not take the place of the stored one. */
  async function refusalOf(state: SignInState, did: Did, grant: NewGrant): Promise<FinishFailure | undefined> {
    // The server's own chooser lets a member switch to another account than the one they typed.
    if (state.did !== null && did !== state.did) return "account_mismatch";
    const spaces = await options.askForSpaces(grant, did);
    if (spaces === "allowed") return undefined;
    if (spaces === "not_allowed") return "scope_missing";
    return spaces === "unsupported" ? "spaces_unsupported" : "pds_unreachable";
  }

  /** Stores the new grant over the old one, then ends the old one at its server. False when the old one stays. */
  async function keep(did: Did, grant: NewGrant): Promise<boolean> {
    let replaced: Replaced<SavedSession>;
    try {
      replaced = await options.scopes.replace(did, grant.saved());
    } catch (cause) {
      // Either grant may be the stored one now, so neither is ended.
      log.warn("oauth.callback_failed", { kind: className(cause) });
      return false;
    }
    if (!replaced.stored) {
      log.warn("oauth.callback_failed", { kind: "not_stored" });
      await endNewGrant(grant, log);
      return false;
    }
    if (replaced.old !== undefined) {
      const ended = options.endSaved(did, replaced.old);
      await withRevokeTimeout(ended, AbortSignal.timeout(END_OLD_MS)).catch((cause: unknown) =>
        log.warn("oauth.revoke_failed", { kind: className(cause) }),
      );
    }
    return true;
  }

  return {
    async start(handle, nonce, deadline) {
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
      const appState = sealState({ nonce, did });
      const result = await authorize(client, handle, { appState, deadline, log });
      return result.ok ? { ok: true, url: result.url.href } : result;
    },
    async create(nonce, deadline) {
      if (!BROWSER_NONCE.test(nonce)) throw new RangeError("grant.create: the nonce is not 32 bytes of base64url");
      if (options.signUpServer === undefined) return { ok: false, reason: "sign_up_closed" };
      const appState = sealState({ nonce, did: null });
      const result = await authorize(client, options.signUpServer, { appState, prompt: "create", deadline, log });
      return result.ok ? { ok: true, url: result.url.href } : result;
    },
    async finish(query, nonce) {
      const refuse = (reason: FinishFailure, kind: string = reason): FinishResult => {
        log.warn("oauth.callback_failed", { kind });
        return { ok: false, reason };
      };
      const appState = await options.pending(query.get("state") ?? "");
      if (appState === undefined) return { ok: false, reason: "expired" };
      const state = openState(appState);
      if (state === null || !BROWSER_NONCE.test(nonce) || !sameNonce(state.nonce, nonce))
        return refuse("state_mismatch", "app_state");

      const result = await completeAuthorization(options.exchange, query, log);
      if (!result.ok) {
        // A refusal the server explains (consent denied, a page needed) is a failed sign-in.
        return { ok: false, reason: result.reason === "interaction_required" ? "failed" : result.reason };
      }
      const { did, grant } = result;
      const refusal = await refusalOf(state, did, grant);
      if (refusal !== undefined) {
        await endNewGrant(grant, log);
        return refuse(refusal);
      }
      return (await keep(did, grant)) ? { ok: true, did } : { ok: false, reason: "failed" };
    },
    signingIn: (fn) => options.scopes.during(fn),
    async endIfLast(did, remaining, deadline, afterwards) {
      try {
        await options.scopes.exclusive(did, async () => {
          if ((await remaining()) === 0) await end(did, deadline);
          await afterwards?.();
        });
      } catch (cause) {
        log.warn("oauth.revoke_failed", { kind: className(cause) });
        throw cause;
      }
    },
    end,
  };
}
