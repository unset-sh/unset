// One sign-in at a time per account, against the last browser's sign-out. The library's `callback` revokes and deletes
// the account's stored token set before it stores the new one, and every session rides on its DID's token set
// (migration 0006). So a sign-in (`during`) and a last-browser sign-out (`exclusive`) each hold the account's own OAuth
// lock for their whole scope (docs/libs.md, "Sign-in lock"); inside a scope the library's lock calls reuse it. A
// delete inside a sign-in waits for the end and is dropped when a store follows it.
import { AsyncLocalStorage } from "node:async_hooks";

/** `requestLock` as the OAuth library calls it: runs `fn` holding the named lock in every replica. */
export type NamedLock = <T>(name: string, fn: () => T | PromiseLike<T>, onLost?: () => void) => Promise<T>;
/** The OAuth library's session store, as it calls it (NodeSavedSessionStore). */
export type TokenSetStore<V> = {
  get(did: string, options?: { signal?: AbortSignal }): Promise<V | undefined>;
  set(did: string, value: V): Promise<void>;
  del(did: string): Promise<void>;
};

/** The lock name the library passes to `requestLock` for an account. */
const lockName = (did: string): string => `@atproto-oauth-client-${did}`;

type Held = { readonly name: string; readonly release: () => void; ended: Promise<unknown> };
type Scope = {
  held: Promise<Held> | null;
  deleteAtEnd: string | null;
  open: boolean;
  readonly deferDelete: boolean;
  readonly lock: NamedLock;
  readonly lost: AbortController;
};

export function createSignInLock<V>(options: {
  readonly store: TokenSetStore<V>;
  readonly lock: NamedLock;
  /** The lock an `exclusive` scope holds: one that stays held however long its work runs. */
  readonly exclusiveLock?: NamedLock;
}): {
  tokenSets: TokenSetStore<V>;
  requestLock: NamedLock;
  during: <T>(fn: () => Promise<T>) => Promise<T>;
  exclusive: <T>(did: string, fn: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  /** Aborts when the scope this runs in loses its lock; undefined outside one. */
  lost: () => AbortSignal | undefined;
} {
  const { store, lock } = options;
  const exclusiveLock = options.exclusiveLock ?? lock;
  const scopes = new AsyncLocalStorage<Scope>();
  // Work the scope started can outlive it (a revoke the logout deadline gave up on); once the
  // scope has ended, that work reaches the store and the lock directly, as outside any scope.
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

  async function hold(scope: Scope, name: string): Promise<void> {
    scope.held ??= take(scope, name);
    if ((await scope.held).name !== name) throw new Error("sign-in lock: one account per sign-in");
  }

  const tokenSets: TokenSetStore<V> = {
    get: (did, read) => store.get(did, read),
    async set(did, value) {
      const scope = live();
      if (scope !== undefined) await hold(scope, lockName(did));
      await store.set(did, value);
      // Only a stored replacement cancels the pending delete: a failed write leaves the old set to be deleted.
      if (scope !== undefined) scope.deleteAtEnd = null;
    },
    async del(did) {
      const scope = live();
      if (scope === undefined) return store.del(did);
      await hold(scope, lockName(did));
      if (scope.open && scope.deferDelete) scope.deleteAtEnd = did;
      else await store.del(did);
    },
  };

  async function requestLock<T>(name: string, fn: () => T | PromiseLike<T>): Promise<T> {
    const scope = live();
    if (scope === undefined) return lock(name, fn);
    await hold(scope, name);
    return await fn();
  }

  async function run<T>(fn: () => Promise<T>, deferDelete: boolean, scopeLock: NamedLock): Promise<T> {
    const scope: Scope = {
      held: null,
      deleteAtEnd: null,
      open: true,
      deferDelete,
      lock: scopeLock,
      lost: new AbortController(),
    };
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
        const scope = scopes.getStore() as Scope;
        await hold(scope, lockName(did));
        return fn(scope.lost.signal);
      },
      false,
      exclusiveLock,
    );

  return { tokenSets, requestLock, during, exclusive, lost: () => live()?.lost.signal };
}
