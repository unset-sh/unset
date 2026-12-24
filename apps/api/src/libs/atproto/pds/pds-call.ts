// One wrapper for every call to a member's PDS. It restores the OAuth session, classifies the failure, and never turns an
// outage into a logout. It runs a call once more after a 5xx or a timeout, and only one the caller marked `idempotent`: a
// read, or a write that says the same thing twice (a put at a fixed key, a delete, an upload of the same bytes). Any other
// write is never repeated after a result that leaves open whether it landed. What may go out again is one the PDS refused
// before running it, with a documented challenge: the OAuth library answers a nonce (RFC 9449 section 9: a 401 with
// `DPoP-Nonce`) and an `invalid_token` once each (@atproto/oauth-client 0.11.1 fetch-dpop.js, oauth-session.js). An
// operation gets two clients over the one session (PdsOperation in repo-record.ts); both take what OAuthSession is, a
// fetchHandler.
import { changeTime, timeIsOver } from "../../../shared/change-time.ts";
import { Agent } from "@atproto/api";
import { untilAbort } from "@unset-sh/server-kit";
import type { Did } from "../../../shared/identity/index.ts";
import { type Logger, warnOf } from "../../../shared/log/index.ts";
import { viewMemo } from "../../../shared/one-view.ts";
import { StoreError } from "../../../shared/store-error.ts";
import { askingToWrite } from "../write-check.ts";
import { className, opFailure, restoreOutcome, SpaceRulesError, statusOf, wroteNothing } from "./pds-errors.ts";
import { memberClient } from "./repo-client.ts";
import type { PdsCall, PdsOperation } from "./repo-record.ts";

/** A route passes `timeoutMs` for an upload. */
export const PDS_CALL_TIMEOUT_MS = 10_000;
/** @public For the picture upload route, which passes it as `timeoutMs`. */
export const PDS_UPLOAD_TIMEOUT_MS = 30_000;

export type PdsResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | {
      readonly kind: "transient";
      readonly code: "pds_unavailable" | "pds_rate_limited" | "lock_timeout";
      /**
       * Set only when the call certainly wrote nothing: `op` never ran, or its one request got a refusal that the PDS
       * documents. Left out, a write may have landed, in this attempt or the one before it.
       */
      readonly wroteNothing?: "not_sent" | "refused";
    }
  | { readonly kind: "auth_dead" }
  | { readonly kind: "scope_missing" }
  | { readonly kind: "rejected"; readonly xrpcError: string; readonly status: number };

export type PdsContext = {
  readonly memo: Map<string, unknown>;
  readonly deadline: AbortSignal;
  /**
   * When `deadline` fires, on `performance.now()`'s clock: the route handler's own `deadlineAt` (shared/http routes.ts),
   * passed through unchanged, so a retry can tell whether it still fits. Monotonic, never a wall-clock time.
   */
  readonly deadlineAt: number;
};

/** What `OAuthSession.fetchHandler` is. `Agent` takes this shape. */
type SessionFetch = {
  fetchHandler(url: string, init: RequestInit): Promise<Response>;
};
type OauthClient<S> = { restore(sub: string, refresh?: "auto"): Promise<S> };

export type GrantCheck = "live" | ReturnType<typeof restoreOutcome>;

export type PdsCallDeps<S extends SessionFetch> = {
  /** The one OAuth client. `restore` is called only in this file (the guard scans for `client.restore(`). */
  readonly client: OauthClient<S>;
  /**
   * Runs one use of the DID's token set, so that a delete in it takes only the set it used (sign-in-lock.ts). For a
   * request on `session` it fails with `store.superseded`, before anything is sent, once the stored set is a newer
   * sign-in's and not that session's.
   */
  readonly attempt: <T>(use: () => Promise<T>, session?: S) => Promise<T>;
  /**
   * Inside `attempt`: forgets the grant that failed, by deleting its token set. A set a newer sign-in stored stays, and
   * so do the member's browsers, which reconnect.
   */
  readonly forgetGrant: (did: Did) => Promise<void>;
  /** One SELECT: a token set is stored. A 401 with the set gone is `auth_dead`. */
  readonly tokenSetRemains: (did: Did) => Promise<boolean>;
  /**
   * Whether `did`'s account is still the one that asked for the work running now (shared/identity/asker.ts). Asked before
   * their session is restored and as each write leaves: a member who deleted their account and signed up again has a
   * session here that an old request must not use. Without it, nobody asks.
   */
  readonly sameAccount?: (did: Did) => Promise<boolean>;
  /**
   * Tells the member that others could read their space of `spaceType`: `open` before unset tries to close it, `closed`
   * once it has. Until the first is kept, nothing is changed or written.
   */
  readonly spaceOpen?: (did: Did, spaceType: string, state: "open" | "closed") => Promise<void>;
  /**
   * `session`, restored just now inside `attempt`, for the requests of one view that only read: they share the turn of
   * the lock the restore took (oauth/view-session.ts). Without it, each request takes its own.
   */
  readonly forReads?: (did: Did, session: S) => S;
  readonly log: Logger;
  readonly callTimeoutMs?: number;
};

export type CallOpts = {
  readonly idempotent: boolean;
  readonly timeoutMs?: number;
  /**
   * Once this aborts, no further request of `op` is sent, reads included: a call without it only stops waiting for an `op`
   * that goes on. A request already sent cannot be called back, so the PDS may still carry that one out.
   */
  readonly stop?: AbortSignal;
  /** Refuses whatever `op` sends that is not a GET: a call for reads whose requests go out over what the reads share. */
  readonly readsOnly?: true;
  /** What the call's writes are made under; a call without it asks nobody. */
  readonly lease?: WriteLease;
};

/** What a writer holds while it may write for a member, such as the lock on their page. */
export type WriteLease = {
  /**
   * Asked as each request that writes to `did`'s PDS leaves (write-check.ts), after any renewal of their credentials and
   * for a retry too: no more is sent once it says no.
   */
  readonly stillHeld: (did: Did) => Promise<boolean>;
};

/** `pdsCall` for work done under `lease`. */
export const underLease =
  (pdsCall: PdsCall, lease: WriteLease): PdsCall =>
  (ctx, did, op, opts) =>
    pdsCall(ctx, did, op, { ...opts, lease });

const unavailable = { kind: "transient", code: "pds_unavailable" } as const;
const notSent = { ...unavailable, wroteNothing: "not_sent" } as const;

function backoffMs(): number {
  return 200 + Math.floor(Math.random() * 401);
}

function fits(deadlineAt: number, timeoutMs: number, waitMs: number): boolean {
  return deadlineAt - performance.now() > waitMs + timeoutMs;
}

/**
 * `agent` with every request it makes ended by `signal`, so work the caller stopped waiting for makes no further one.
 * With `readsOnly` it makes none that could write. The rest of the session stays the library's, its renewals included:
 * callers read its token's facts through `sessionManager`.
 */
function stoppable(agent: Agent, signal: AbortSignal, readsOnly: boolean): Agent {
  const session = agent.sessionManager;
  const fetchHandler: Agent["fetchHandler"] = (url, init) => {
    signal.throwIfAborted();
    if (readsOnly && !onlyReads(init)) throw new Error("a call that only reads was about to write");
    const until = init.signal ? AbortSignal.any([init.signal, signal]) : signal;
    return session.fetchHandler(url, { ...init, signal: until });
  };
  return new Agent(Object.create(session, { fetchHandler: { value: fetchHandler } }) as SessionFetch);
}

/** `given`, ending no later than the change this call is part of. */
function inTime(given: PdsContext | null): PdsContext | null {
  const time = changeTime();
  if (time === undefined) return given;
  if (given === null) return { memo: new Map(), ...time };
  return {
    ...given,
    deadline: AbortSignal.any([given.deadline, time.deadline]),
    deadlineAt: Math.min(given.deadlineAt, time.deadlineAt),
  };
}

/** The request's time is over. */
const spent = (ctx: PdsContext | null): boolean => ctx !== null && timeIsOver(ctx);

/** Throws once the time of the request `init` belongs to is over. */
function throwIfSpent(init: RequestInit): void {
  init.signal?.throwIfAborted();
  const time = changeTime();
  if (time !== undefined && timeIsOver(time)) throw new Error("the time is over");
}

/** `restored`, or that nothing was sent once `deadline` fires; a renewal it waits for goes on. */
function beforeDeadline<T>(restored: Promise<T>, deadline: AbortSignal): Promise<T | typeof notSent> {
  return untilAbort(restored, deadline).catch((error: unknown) => {
    if (deadline.aborted) return notSent;
    throw error;
  });
}

function delay(ms: number, deadline: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (deadline.aborted) {
      reject(deadline.reason instanceof Error ? deadline.reason : new Error("AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      deadline.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(deadline.reason instanceof Error ? deadline.reason : new Error("AbortError"));
    };
    deadline.addEventListener("abort", onAbort, { once: true });
  });
}

/** A restored session, and what its requests that only read go over. */
type Restored<S> = { readonly session: S; readonly reads: S };

const onlyReads = (init: RequestInit): boolean => (init.method ?? "GET").toUpperCase() === "GET";

export function createPdsCall<S extends SessionFetch>(deps: PdsCallDeps<S>) {
  const timeoutDefault = deps.callTimeoutMs ?? PDS_CALL_TIMEOUT_MS;
  const sameAccount = deps.sameAccount ?? (() => Promise.resolve(true));

  /** Inside `attempt`. In a view of a page its reads share the turn of the lock this takes. */
  async function restored(did: Did, inView: boolean): Promise<Restored<S>> {
    const session = await deps.client.restore(did);
    return { session, reads: inView ? (deps.forReads?.(did, session) ?? session) : session };
  }

  /**
   * The XRPC client over one restored session. Only this file constructs it (pds-call.guard). Each request is its own
   * use of the token set: the library refreshes it, and deletes one the PDS still refuses. The session stays the
   * library's own object, since callers read its token's facts through `agent.sessionManager`. It sends nothing once
   * `stop` has aborted, and nothing that writes once `mayWrite` says no.
   *
   * A member who signs in on a second browser replaces the token set, and this session's key does not fit the new one.
   * The request that finds out was not sent, so it goes out once on a session restored from the new set, and so do those
   * after it. `mayWrite` is asked again for each.
   */
  function xrpcFromSession(
    did: Did,
    opened: Restored<S>,
    inView: boolean,
    mayWrite: () => Promise<void>,
    stop?: AbortSignal,
  ): Agent {
    const { session } = opened;
    const requestsOn = ({ session: own, reads }: Restored<S>): SessionFetch["fetchHandler"] => {
      const [send, read] = [own.fetchHandler.bind(own), reads.fetchHandler.bind(reads)];
      return (url, init) =>
        deps.attempt(async () => {
          stop?.throwIfAborted();
          return askingToWrite(mayWrite, () => (onlyReads(init) ? read : send)(url, init));
        }, own);
    };
    let send = requestsOn(opened);
    session.fetchHandler = async (url, init) => {
      try {
        return await send(url, init);
      } catch (error: unknown) {
        if (!(error instanceof StoreError) || error.code !== "store.superseded") throw error;
        if (!(await sameAccount(did))) throw new Error("another account's sign-in", { cause: error });
        throwIfSpent(init);
        send = requestsOn(await deps.attempt(() => restored(did, inView)));
        throwIfSpent(init);
        return send(url, init);
      }
    };
    return new Agent(session);
  }

  const dead: PdsResult<never> = { kind: "auth_dead" };

  /** Inside the restore that failed: ends its grant. A member who signed in again meanwhile has only to try again. */
  async function authDead(did: Did): Promise<PdsResult<never>> {
    try {
      await deps.forgetGrant(did);
      if (await deps.tokenSetRemains(did)) return notSent;
    } catch (error: unknown) {
      deps.log.warn("pds.unexpected", { kind: className(error) });
    }
    return dead;
  }

  /** The session, or how restoring it failed. */
  function restore(did: Did, inView: boolean): Promise<Restored<S> | PdsResult<never>> {
    return deps.attempt(async () => {
      try {
        return await restored(did, inView);
      } catch (error: unknown) {
        const outcome = restoreOutcome(error);
        if (outcome === "auth_dead") return authDead(did);
        // The member signs in again, which replaces it; until then it stays, for a release that can read it.
        if (outcome === "old_format") return dead;
        if (outcome === "lock_timeout") return { ...notSent, code: "lock_timeout" } as const;
        if (outcome === "unexpected") deps.log.warn("pds.unexpected", { kind: className(error) });
        return notSent;
      }
    });
  }

  /** Has the space `found` put right, or throws it again: nothing may be written there. */
  async function correctSpace(did: Did, found: SpaceRulesError): Promise<void> {
    if (found.open) await deps.spaceOpen?.(did, found.spaceType, "open");
    if (!(await found.correct())) {
      deps.log.warn("pds.space_open");
      throw found;
    }
    // It is closed, and they were told that it was open.
    if (found.open) await deps.spaceOpen?.(did, found.spaceType, "closed").catch(warnOf(deps.log, "pds.space_untold"));
  }

  /** `op`, once more from its start when it met a space that had to be put right first. */
  const withSpaceRules =
    <T>(did: Did, op: PdsOperation<T>): PdsOperation<T> =>
    async (agent, client) => {
      try {
        return await op(agent, client);
      } catch (error: unknown) {
        if (!(error instanceof SpaceRulesError)) throw error;
        await correctSpace(did, error);
        return op(agent, client);
      }
    };

  async function pdsCall<T>(
    given: PdsContext | null,
    did: Did,
    op: PdsOperation<T>,
    opts: CallOpts,
  ): Promise<PdsResult<T>> {
    const ctx = inTime(given);
    // A request past its deadline has already answered 503, so nothing may start for it (before restore, which can
    // refresh tokens and wait on the lock, and again before each attempt).
    if (spent(ctx)) return notSent;
    const key = `pds:${did}`;
    const { stop, lease } = opts;
    let leaseLost = false;
    let wrote = false;
    const mayWrite = async () => {
      leaseLost = !((await lease?.stillHeld(did).catch(() => false)) ?? true);
      if (leaseLost) throw new Error("write lease lost");
      if (!(await sameAccount(did))) throw new Error("asked for by another account");
      stop?.throwIfAborted();
      wrote = true;
    };
    // A client that stops or asks is this call's own, never the request's shared one.
    const shared = stop === undefined && lease === undefined;
    const inView = shared && ctx !== null && ctx.memo === viewMemo();
    let xrpc = shared ? (ctx?.memo.get(key) as Agent | undefined) : undefined;
    if (xrpc === undefined) {
      const same = await sameAccount(did).catch(warnOf(deps.log, "pds.account_unread"));
      if (same === undefined) return notSent;
      if (!same) return dead;
      // Postgres may have answered late, and restoring can renew the grant. A renewal already asked for goes on, and what
      // it brings is stored: its refresh token is spent.
      if (spent(ctx)) return notSent;
      const restored = restore(did, inView);
      const session = await (ctx === null ? restored : beforeDeadline(restored, ctx.deadline));
      if ("kind" in session) return session;
      xrpc = xrpcFromSession(did, session, inView, mayWrite, stop);
      if (shared) ctx?.memo.set(key, xrpc);
    }
    const timeoutMs = opts.timeoutMs ?? timeoutDefault;
    let attempt = 0;
    while (attempt < 2) {
      attempt += 1;
      if (spent(ctx)) return attempt === 1 ? notSent : unavailable;
      const timer = AbortSignal.timeout(timeoutMs);
      const signal = ctx === null ? timer : AbortSignal.any([timer, ctx.deadline]);
      try {
        const agent = stoppable(xrpc, signal, opts.readsOnly === true);
        const client = memberClient(agent.sessionManager, did);
        return { kind: "ok", value: await untilAbort(withSpaceRules(did, op)(agent, client), signal) };
      } catch (error: unknown) {
        // An earlier write of `op`, such as the space it made first, may have landed.
        if (leaseLost && !wrote) return notSent;
        if (spent(ctx) || leaseLost) return unavailable;
        if (!(await sameAccount(did).catch(() => true))) return dead;
        const failure = opFailure(error);
        if (failure.kind === "unauthorized") {
          const live = await deps.tokenSetRemains(did).catch(() => true);
          if (!live) return dead;
          deps.log.warn("pds.401_with_live_set");
          // Only an attempt that may have landed is followed by another.
          return attempt === 1 && wroteNothing(error) ? { ...unavailable, wroteNothing: "refused" } : unavailable;
        }
        if (failure.kind === "rate_limited") return { kind: "transient", code: "pds_rate_limited" };
        if (failure.kind === "scope_missing") {
          // The grant predates a permission the app now asks for, or the member left it out: not an outage.
          deps.log.warn("pds.scope_missing");
          return failure;
        }
        if (failure.kind === "rejected") return failure;
        const wait = backoffMs();
        const retry =
          opts.idempotent &&
          attempt === 1 &&
          (failure.kind === "retryable" || timer.aborted) &&
          (ctx === null || fits(ctx.deadlineAt, timeoutMs, wait));
        if (!retry) {
          if (failure.kind === "unexpected" && statusOf(error) === undefined) {
            deps.log.warn("pds.unexpected", { kind: className(error) });
          }
          return unavailable;
        }
        if (ctx !== null) {
          try {
            await delay(wait, ctx.deadline);
          } catch {
            return unavailable;
          }
        } else {
          await delay(wait, AbortSignal.timeout(wait + 50));
        }
      }
    }
    return unavailable;
  }

  function checkGrant(did: Did, signal: AbortSignal): Promise<GrantCheck> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutDefault)]);
    return deps.attempt(async () => {
      try {
        await untilAbort(deps.client.restore(did, "auto"), deadline);
        return "live";
      } catch (error: unknown) {
        if (deadline.aborted) return "unavailable";
        const outcome = restoreOutcome(error);
        if (outcome === "auth_dead") return (await authDead(did)).kind === "auth_dead" ? outcome : "live";
        if (outcome === "unexpected") deps.log.warn("pds.unexpected", { kind: className(error) });
        return outcome;
      }
    });
  }

  return { pdsCall, checkGrant };
}
