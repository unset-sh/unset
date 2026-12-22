// One sign-in at a time per account, against the last browser's sign-out. The library's `callback` revokes and deletes
// the account's stored token set before it stores the new one, and every session rides on its DID's token set
// (migration 0006). So a sign-in (`during`) and a last-browser sign-out (`exclusive`) each hold the account's own OAuth
// lock for their whole scope (docs/libs.md, "Sign-in lock"); inside a scope the library's lock calls reuse it. A
// delete inside a sign-in waits for the end and is dropped when a store follows it. Every other use of an account's
// token set (`attempt`) holds no lock by the time it deletes one that failed, so it deletes only the set it used, never
// one stored since.
import { AsyncLocalStorage } from "node:async_hooks";

/** `requestLock` as the OAuth library calls it: runs `fn` holding the named lock in every replica. */
export type NamedLock = <T>(name: string, fn: () => T | PromiseLike<T>, onLost?: () => void) => Promise<T>;
/** The OAuth library's session store, as it calls it (NodeSavedSessionStore). */
export type TokenSetStore<V> = {
  get(did: string, options?: { signal?: AbortSignal }): Promise<V | undefined>;
  set(did: string, value: V): Promise<void>;
  del(did: string): Promise<void>;
};
/** The store beneath, which can also replace or delete a token set only while it is still the one stored. */
type ComparingStore<V> = TokenSetStore<V> & {
  /** Deletes `did`'s token set if it is still `used`, a value this store's `get` returned or its `set` was given. */
  delIfStored(did: string, used: V): Promise<void>;
  /** Stores `value` in place of `used`, trying again for some seconds; throws when another set or none is stored. */
  replaceIfStored(did: string, used: V, value: V): Promise<void>;
};

/** The lock name the library passes to `requestLock` for an account. */
const lockName = (did: string): string => `@atproto-oauth-client-${did}`;

type Held = { readonly name: string; readonly release: () => void; ended: Promise<unknown> };
type Scope<V> = {
  /** The token set the work is using: the last it read under the account's lock, or stored. */
  used: V | undefined;
  /** The library runs under the account's lock now, so what it reads is what it will use. */
  locked: boolean;
  held: Promise<Held> | null;
  deleteAtEnd: string | null;
  open: boolean;
  readonly deferDelete: boolean;
  readonly lock: NamedLock;
  readonly lost: AbortController;
};

export function createSignInLock<V>(options: {
  readonly store: ComparingStore<V>;
  readonly lock: NamedLock;
  /** The lock an `exclusive` scope holds: one that stays held however long its work runs. */
  readonly exclusiveLock?: NamedLock;
}): {
  tokenSets: TokenSetStore<V>;
  requestLock: NamedLock;
  during: <T>(fn: () => Promise<T>) => Promise<T>;
  exclusive: <T>(did: string, fn: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  attempt: <T>(fn: () => Promise<T>) => Promise<T>;
} {
  const { store, lock } = options;
  const exclusiveLock = options.exclusiveLock ?? lock;
  const scopes = new AsyncLocalStorage<Scope<V>>();
  // Work the scope started can outlive it (a revoke the logout deadline gave up on); once the
  // scope has ended, that work takes the lock itself and deletes as an `attempt` does.
  const live = (): Scope<V> | undefined => {
    const scope = scopes.getStore();
    return scope?.open === true ? scope : undefined;
  };

  /** Resolves once the lock is held; the lock is let go when `release` is called. A failed wait rejects. */
  function take(scope: Scope<V>, name: string): Promise<Held> {
    return new Promise((resolve, reject) => {
      let release = (): void => undefined;
      const released = new Promise<void>((done) => {
        release = done;
      });
      const held: Held = { name, release, ended: Promise.resolve() };
      held.ended = scope.lock(
        name,
        async () => {
          resolve(held);
          await released;
        },
        () => scope.lost.abort(),
      );
      held.ended.catch(reject);
    });
  }

  async function hold(scope: Scope<V>, name: string): Promise<void> {
    scope.held ??= take(scope, name);
    if ((await scope.held).name !== name) throw new Error("sign-in lock: one account per sign-in");
  }

  const tokenSets: TokenSetStore<V> = {
    async get(did, read) {
      const value = await store.get(did, read);
      // The library reads once more after its lock, to see whether there is a set to delete: that one it never used.
      const scope = scopes.getStore();
      if (scope?.locked === true) scope.used = value;
      return value;
    },
    async set(did, value) {
      const scope = live();
      if (scope !== undefined) await hold(scope, lockName(did));
      const user = scopes.getStore();
      // Under its lock the library only renews the set it read there. That set's refresh token is spent, so the write
      // is worth waiting for, and may land only on that set: the lock can be lost while it waits.
      if (user?.locked === true && user.used !== undefined) await store.replaceIfStored(did, user.used, value);
      else await store.set(did, value);
      if (user !== undefined) user.used = value;
      // Only a stored replacement cancels the pending delete: a failed write leaves the old set to be deleted.
      if (scope !== undefined) scope.deleteAtEnd = null;
    },
    async del(did) {
      const scope = live();
      if (scope === undefined) {
        const past = scopes.getStore();
        if (past === undefined) return store.del(did);
        return past.used === undefined ? undefined : store.delIfStored(did, past.used);
      }
      await hold(scope, lockName(did));
      if (scope.open && scope.deferDelete) scope.deleteAtEnd = did;
      else await store.del(did);
    },
  };

  async function requestLock<T>(name: string, fn: () => T | PromiseLike<T>): Promise<T> {
    const scope = scopes.getStore();
    if (scope === undefined) return lock(name, fn);
    const underLock = async () => {
      scope.locked = true;
      try {
        return await scopes.run(scope, async () => fn());
      } finally {
        scope.locked = false;
      }
    };
    if (!scope.open) return lock(name, underLock);
    await hold(scope, name);
    return underLock();
  }

  const scopeOf = (options: Pick<Scope<V>, "open" | "deferDelete" | "lock">): Scope<V> => ({
    ...options,
    used: undefined,
    locked: false,
    held: null,
    deleteAtEnd: null,
    lost: new AbortController(),
  });

  async function run<T>(fn: () => Promise<T>, deferDelete: boolean, scopeLock: NamedLock): Promise<T> {
    const scope = scopeOf({ open: true, deferDelete, lock: scopeLock });
    try {
      return await scopes.run(scope, fn);
    } finally {
      scope.open = false;
      const held = scope.held === null ? null : await scope.held.catch(() => null);
      if (held !== null) {
        try {
          if (scope.deleteAtEnd !== null) await store.del(scope.deleteAtEnd);
        } finally {
          held.release();
          // The holder's own failure reached its caller; this only waits for the lock's end.
          // ast-grep-ignore: no-silent-catch
          await held.ended.catch(() => undefined);
        }
      }
    }
  }

  /** A sign-in: a delete waits for the end and is dropped when a store follows it. */
  const during = <T>(fn: () => Promise<T>): Promise<T> => run(fn, true, lock);

  /**
   * Runs `fn` holding `did`'s lock for its whole run; the library's lock calls inside it reuse that lock, and a delete
   * goes to the store at once, ending the sessions on it while `fn` still runs. It holds `exclusiveLock`; `lost` aborts
   * if that lock goes with its connection before `fn` ends.
   */
  const exclusive = <T>(did: string, fn: (lost: AbortSignal) => Promise<T>): Promise<T> =>
    run(
      async () => {
        const scope = scopes.getStore() as Scope<V>;
        await hold(scope, lockName(did));
        return fn(scope.lost.signal);
      },
      false,
      exclusiveLock,
    );

  /**
   * One use of an account's token set outside a sign-in or sign-out: a restore, or a call to its PDS. A delete in it,
   * the library's or ours, takes only the set this use read or stored, so what another replica's sign-in stored since
   * stays, and the sessions on it. Inside a live scope the scope's lock already keeps sign-ins out.
   */
  const attempt = <T>(fn: () => Promise<T>): Promise<T> =>
    live() === undefined ? scopes.run(scopeOf({ open: false, deferDelete: false, lock }), fn) : fn();

  return { tokenSets, requestLock, during, exclusive, attempt };
}
