// One sign-in at a time per account, against the last browser's sign-out. All browsers of a member use the
// one token set of their DID, so a sign-in replaces the stored set in place, and never deletes it first. A sign-in (`during`)
// holds the account's sign-in turn from reading that set until its own set and session row are stored, and a last-browser sign-out (`exclusive`)
// for its whole scope (docs/libs.md, "Sign-in lock"); inside a scope the library's lock calls reuse it. A lock can go
// while the work under it runs on, and every other use of a token set (`attempt`) holds none by the time it deletes one
// that failed. So whatever a scope writes or deletes names the versions it knows, and leaves alone one stored since.
// A restored session signs with the key of the set it came from, but the library reads the stored set anew for each of
// its requests. A set of another key is a newer sign-in's: such a session is not handed it, so it can't spend or delete it.
import { AsyncLocalStorage } from "node:async_hooks";
import { StoreError } from "../../../shared/store-error.ts";
import type { Admission, Replaceable } from "../../postgres/oauth-stores.ts";

/**
 * `requestLock` as the OAuth library calls it: runs `fn` holding the named lock in every replica. `fn` gets a function
 * that asks whether the lock is held at that moment.
 */
export type NamedLock = <T>(
  name: string,
  fn: (stillHeld: () => Promise<boolean>) => T | PromiseLike<T>,
  onLost?: () => void,
) => Promise<T>;
/** The OAuth library's session store, as it calls it (NodeSavedSessionStore). */
export type TokenSetStore<V> = {
  get(did: string, options?: { signal?: AbortSignal }): Promise<V | undefined>;
  set(did: string, value: V): Promise<void>;
  del(did: string): Promise<void>;
};
/** The store beneath. A version names one stored token set: no two are alike, and storing again makes a new one. */
type VersionedStore<V> = TokenSetStore<V> & {
  /** The version `get` read `value` as, or that a write gave it, landed or not; undefined for any other value. */
  versionOf(value: V): string | undefined;
  /** The version stored for `did`, read without opening it. */
  current(did: string): Promise<string | undefined>;
  /** What a sign-in is about to replace: its version, and its value unless it does not open or is in a form no longer read. */
  replaceable(did: string): Promise<Replaceable<V> | undefined>;
  /**
   * Stores a sign-in's `value` over `old`, which is kept to be ended; without one, where nothing is stored. Throws
   * when something else is, or when the sign-in is no longer admitted.
   */
  setOver(did: string, old: Replaceable<V> | undefined, value: V, admission: Admission): Promise<void>;
  /** Takes `old` out of use and keeps it to be ended, under the id it answers. Throws when something else is stored. */
  retire(did: string, old: Replaceable<V>): Promise<string>;
  /** Stores a renewed `value` over one of `known`, trying again for some seconds; throws when another or none is stored. */
  renew(did: string, known: readonly string[], value: V): Promise<void>;
  /** Deletes `did`'s token set if it is one of `known`. */
  delKnown(did: string, known: readonly string[]): Promise<void>;
  /** Names the DPoP key `value` is bound to. A renewal keeps the key; each sign-in makes its own. */
  keyOf(value: V): string;
};

/** A token set as it is stored, and the version that names it. */
export type UsedSet<V> = { readonly value: V; readonly version: string };

/** The lock name the library passes to `requestLock` for an account. */
const lockName = (did: string): string => `@atproto-oauth-client-${did}`;

type Held = {
  readonly name: string;
  readonly release: () => void;
  ended: Promise<unknown>;
  stillHeld: () => Promise<boolean>;
};
type ScopeOf<V> = {
  /** The versions the work may replace or delete: what it read under the account's lock and wrote since. */
  known: readonly string[] | undefined;
  /** What the library last read under the account's lock, or has stored since. */
  used: UsedSet<V> | undefined;
  /** The work may end the grant it began with (`exclusive`, `ending`), so it is handed no other version. */
  ends: boolean;
  /** The library runs under the account's lock now, so what it reads is what it will use. */
  locked: boolean;
  /** Settles when the library's last call under the scope's lock has. */
  turn: Promise<unknown>;
  held: Promise<Held> | null;
  open: boolean;
  readonly lock: NamedLock;
  readonly lost: AbortController;
};

/** A grant taken out of use: the id it waits for its end under, and its value unless it does not open. */
export type Retired<V> = { readonly id: string; readonly value: V | undefined };

export function createSignInLock<V>(options: {
  readonly store: VersionedStore<V>;
  /** What a renewal holds. */
  readonly lock: NamedLock;
  /**
   * What a sign-in and whatever ends a grant hold for their whole scope: it keeps out `lock`'s holders and each other.
   * Left out, `lock`.
   */
  readonly turn?: NamedLock;
}): {
  tokenSets: TokenSetStore<V>;
  requestLock: NamedLock;
  during: <T>(fn: () => Promise<T>) => Promise<T>;
  stored: (did: string) => Promise<Replaceable<V> | undefined>;
  replace: (did: string, old: Replaceable<V> | undefined, value: V, admission: Admission) => Promise<boolean>;
  retire: (did: string) => Promise<Retired<V> | undefined>;
  exclusive: <T>(did: string, fn: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  attempt: <T>(fn: () => Promise<T>, key?: string) => Promise<T>;
  ending: (did: string, fn: () => Promise<void>) => Promise<void>;
  /** Inside `attempt`: the token set this use read under the lock, or stored. Undefined in any other scope. */
  used: () => UsedSet<V> | undefined;
  /** Whether `version` is the one stored for `did` now. It reads without the lock and opens nothing. */
  stillStored: (did: string, version: string) => Promise<boolean>;
  /** Aborts when the scope this runs in loses its lock; undefined outside one. */
  lost: () => AbortSignal | undefined;
  /** Asks whether the scope this runs in holds its lock at this moment; false outside one. */
  stillHeld: () => Promise<boolean>;
} {
  type Scope = ScopeOf<V>;
  const { store, lock } = options;
  const turn = options.turn ?? lock;
  const scopes = new AsyncLocalStorage<Scope>();
  /** The key of the session whose request runs now; undefined while a session is restored or ended. */
  const signing = new AsyncLocalStorage<string | undefined>();
  // Work the scope started can outlive it (a revoke the logout deadline gave up on). It may still delete what the scope
  // knew, and store a set it has renewed.
  const live = (): Scope | undefined => {
    const scope = scopes.getStore();
    return scope?.open === true ? scope : undefined;
  };

  /** Resolves once the lock is held; the lock is let go when `release` is called. A failed wait rejects. */
  function take(scope: Scope, name: string): Promise<Held> {
    return new Promise((resolve, reject) => {
      let release = (): void => undefined;
      const released = new Promise<void>((done) => {
        release = done;
      });
      const held: Held = { name, release, ended: Promise.resolve(), stillHeld: () => Promise.resolve(false) };
      held.ended = scope.lock(
        name,
        async (stillHeld) => {
          held.stillHeld = stillHeld;
          resolve(held);
          await released;
        },
        () => scope.lost.abort(),
      );
      held.ended.catch(reject);
    });
  }

  async function hold(scope: Scope, name: string): Promise<Held> {
    scope.held ??= take(scope, name);
    const held = await scope.held;
    if (held.name !== name) throw new Error("sign-in lock: one account per sign-in");
    return held;
  }

  /** As `hold`, for work that must not go on without the lock: throws once it is known to be lost. */
  async function stillHold(scope: Scope, name: string): Promise<Held> {
    const held = await hold(scope, name);
    if (scope.lost.signal.aborted) throw new Error("sign-in lock: lost");
    return held;
  }

  /**
   * For an ending about to delete: once its lock is gone, a sign-in elsewhere may be about to replace the very set it
   * knows, and has made a session on it. A scope that closed holding its lock has deleted that set by then.
   */
  async function notLost(scope: Scope): Promise<void> {
    const held = scope.open ? await scope.held : null;
    if (held !== null && !(await held.stillHeld())) scope.lost.abort();
    if (scope.lost.signal.aborted) throw new Error("sign-in lock: lost");
  }

  /** What a scope that has read nothing yet may replace or delete: what is stored now. */
  async function knownBy(scope: Scope, did: string): Promise<readonly string[]> {
    if (scope.known === undefined) {
      if (scope.open) await stillHold(scope, lockName(did));
      const version = await store.current(did);
      scope.known = version === undefined ? [] : [version];
    }
    return scope.known;
  }

  const versions = (value: V | undefined): readonly string[] => {
    const version = value === undefined ? undefined : store.versionOf(value);
    return version === undefined ? [] : [version];
  };

  const usedSet = (value: V | undefined): UsedSet<V> | undefined => {
    const version = value === undefined ? undefined : store.versionOf(value);
    return value === undefined || version === undefined ? undefined : { value, version };
  };

  const tokenSets: TokenSetStore<V> = {
    async get(did, read) {
      const scope = scopes.getStore();
      const value = await store.get(did, read);
      const key = signing.getStore();
      if (key !== undefined && value !== undefined && store.keyOf(value) !== key)
        throw new StoreError("store.superseded");
      // A sign-in or a renewal finished between the start of an ending and this read, which can also come after the
      // ending gave up: revoking its set would end it.
      if (scope?.ends === true && !versions(value).every((version) => scope.known?.includes(version)))
        throw new Error("sign-in lock: another token set is stored than the one to end");
      // The library reads once more after its lock, to see whether there is a set to delete: that one it never used.
      if (scope?.locked === true && !scope.ends) {
        scope.known = versions(value);
        scope.used = usedSet(value);
      }
      return value;
    },
    async set(did, value) {
      const scope = scopes.getStore();
      if (scope === undefined) return store.set(did, value);
      try {
        // The library only renews the set it read under its lock. That set's refresh token is spent, so the write is
        // worth waiting for, with the lock or without.
        await store.renew(did, scope.known ?? [], value);
        scope.used = usedSet(value);
      } finally {
        // Also after a failure: the write may have landed although its answer was lost.
        scope.known = [...(scope.known ?? []), ...versions(value)];
      }
    },
    async del(did) {
      const scope = scopes.getStore();
      if (scope === undefined) return store.del(did);
      if (scope.ends) await notLost(scope);
      if (!scope.open) return store.delKnown(did, scope.known ?? []);
      await hold(scope, lockName(did));
      await store.delKnown(did, await knownBy(scope, did));
    },
  };

  async function requestLock<T>(
    name: string,
    fn: (stillHeld: () => Promise<boolean>) => T | PromiseLike<T>,
  ): Promise<T> {
    const scope = scopes.getStore();
    if (scope === undefined) return lock(name, fn);
    const underLock = async (stillHeld: () => Promise<boolean>) => {
      scope.locked = true;
      try {
        return await scopes.run(scope, async () => fn(stillHeld));
      } finally {
        scope.locked = false;
      }
    };
    if (!scope.open) return lock(name, underLock);
    const { stillHeld } = await stillHold(scope, name);
    // The scope's calls still take turns: the library answers a read that finds another under way with what that one
    // brings, which would hand a session a set of another key.
    const mine = scope.turn.then(() => underLock(stillHeld));
    // Its failure reaches its own caller; the next in line only waits.
    // ast-grep-ignore: no-silent-catch
    scope.turn = mine.catch(() => undefined);
    return mine;
  }

  const scopeOf = (options: Pick<Scope, "open" | "lock">): Scope => ({
    ...options,
    known: undefined,
    used: undefined,
    ends: false,
    locked: false,
    turn: Promise.resolve(),
    held: null,
    lost: new AbortController(),
  });

  async function run<T>(fn: () => Promise<T>, scopeLock: NamedLock): Promise<T> {
    const scope = scopeOf({ open: true, lock: scopeLock });
    try {
      return await scopes.run(scope, fn);
    } finally {
      scope.open = false;
      const held = scope.held === null ? null : await scope.held.catch(() => null);
      if (held !== null) {
        held.release();
        // The holder's own failure reached its caller; this only waits for the lock's end.
        // ast-grep-ignore: no-silent-catch
        await held.ended.catch(() => undefined);
      }
    }
  }

  /** A sign-in: it holds the account's turn from `stored` to its end. */
  const during = <T>(fn: () => Promise<T>): Promise<T> => run(fn, turn);

  const signIn = (): Scope => {
    const scope = live();
    if (scope === undefined) throw new Error("sign-in lock: outside a sign-in");
    return scope;
  };

  /**
   * Inside `during`: takes the account's turn and reads the token set a sign-in would replace. A failure to read it is
   * never "there is none": the member's other browsers may be using it.
   */
  async function stored(did: string): Promise<Replaceable<V> | undefined> {
    const scope = signIn();
    await stillHold(scope, lockName(did));
    const old = await store.replaceable(did);
    scope.known = old === undefined ? [] : [old.version];
    return old;
  }

  /**
   * Inside `during`, after `stored`: puts a sign-in's `value` in place of `old`, in one write, so the account never has
   * none. False when it is known not to have landed. Throws when that cannot be known: then either set may be the stored
   * one, and neither may be ended.
   */
  async function replace(
    did: string,
    old: Replaceable<V> | undefined,
    value: V,
    admission: Admission,
  ): Promise<boolean> {
    const scope = signIn();
    if (scope.lost.signal.aborted) return false;
    try {
      await store.setOver(did, old, value, admission);
    } catch {
      const version = store.versionOf(value);
      if (version === undefined || (await store.current(did)) !== version) return false;
    }
    scope.known = versions(value);
    return true;
  }

  /**
   * Inside `exclusive` or `ending`: takes the set stored when that began out of use, so that all it is good for is to be
   * ended. Undefined when there was none, or one in a form no longer read, which goes.
   */
  async function retire(did: string): Promise<Retired<V> | undefined> {
    const scope = scopes.getStore();
    if (scope?.ends !== true) throw new Error("sign-in lock: outside an ending");
    const known = await knownBy(scope, did);
    if (known.length === 0) return undefined;
    const old = await store.replaceable(did);
    if (old === undefined) return undefined;
    if (!known.includes(old.version)) throw new Error("sign-in lock: another token set is stored than the one to end");
    await notLost(scope);
    if (old.value !== undefined || old.unopened !== undefined)
      return { id: await store.retire(did, old), value: old.value };
    await store.delKnown(did, [old.version]);
    return undefined;
  }

  /**
   * Runs `fn` holding `did`'s lock for its whole run; the library's lock calls inside it reuse that lock, and a delete
   * goes to the store at once, while `fn` still runs. `lost` aborts if the lock goes before
   * `fn` ends.
   */
  const exclusive = <T>(did: string, fn: (lost: AbortSignal) => Promise<T>): Promise<T> =>
    run(async () => {
      const scope = scopes.getStore() as Scope;
      await hold(scope, lockName(did));
      // Fixed here, so that whatever this ends is what was stored when it began.
      await knownBy(scope, did);
      scope.ends = true;
      return fn(scope.lost.signal);
    }, turn);

  /**
   * One use of an account's token set outside a sign-in or sign-out: a restore, or a call to its PDS. A delete in it,
   * the library's or ours, takes only the set this use read or stored, so what another replica's sign-in stored since
   * stays. Inside a live scope the scope's lock already keeps sign-ins out.
   *
   * `key` is that of the session a call is made on. Reading a set of another key throws `store.superseded`, which the
   * library takes for a failed read: it sends nothing with that set, and deletes nothing.
   */
  const attempt = <T>(fn: () => Promise<T>, key?: string): Promise<T> =>
    signing.run(key, () => (live() === undefined ? scopes.run(scopeOf({ open: false, lock }), fn) : fn()));

  /**
   * Work that ends `did`'s grant, inside an `exclusive` scope or without the lock. It
   * reads and deletes only what was stored when it began, however late, and does nothing when that was nothing. Throws
   * when a token set is left: one from a newer sign-in or renewal, which this work must not end.
   */
  const ending = (did: string, fn: () => Promise<void>): Promise<void> =>
    attempt(async () => {
      const scope = scopes.getStore() as Scope;
      if ((await knownBy(scope, did)).length === 0) return;
      scope.ends = true;
      await fn();
      if ((await store.current(did)) !== undefined) throw new Error("sign-in lock: a newer token set is stored");
    });

  const used = (): UsedSet<V> | undefined => {
    const scope = scopes.getStore();
    return scope === undefined || scope.open || scope.ends ? undefined : scope.used;
  };
  const stillStored = async (did: string, version: string): Promise<boolean> => (await store.current(did)) === version;

  const stillHeld = async (): Promise<boolean> => (await (await live()?.held)?.stillHeld()) ?? false;

  return {
    tokenSets,
    requestLock,
    during,
    stored,
    replace,
    retire,
    exclusive,
    attempt,
    ending,
    used,
    stillStored,
    lost: () => live()?.lost.signal,
    stillHeld,
  };
}
