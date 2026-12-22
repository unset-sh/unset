// The OAuth client's state and session stores, in the get/set/del shape the library takes (`SimpleStore`). Each value
// is sealed with the context of its own row (sealed-columns.json), so a dump yields nothing usable and a value moved
// to another row does not open. A row whose seal is damaged or does not belong to it is deleted and reads as missing:
// an expired login for state, a new sign-in for a token set. A row sealed under a key id this process does not hold is
// kept and the read fails as unavailable, because a corrected key ring would open it. Every other failure is thrown as
// `store.unavailable` too, whatever the driver threw: the library deletes a token set on any TypeError it meets.
import type { Did } from "../../domains/identity/index.ts";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Logger } from "../../shared/log/index.ts";
import { SealError, type Sealer } from "@unset-sh/seal";
import { compile, createDb, type Db, oauthSession, oauthState } from "@unset-sh/db";
import type { Pool } from "./pool.ts";
import { StoreError } from "../../shared/store-error.ts";
import { untilAbort } from "./until-abort.ts";
import { sealedContext } from "./sealed-columns.ts";

/**
 * `get`'s second argument is the simple-store `GetOptions` (`{ signal?: AbortSignal }`). The library passes `set` and
 * `del` no options; `del`'s optional signal is ours, the deadline of a caller outside the library (sign-out's fallback delete).
 */
export type SealedStore<V> = {
  get(key: string, options?: { readonly signal?: AbortSignal }): Promise<V | undefined>;
  set(key: string, value: V): Promise<void>;
  del(key: string, options?: { readonly signal?: AbortSignal }): Promise<void>;
};
type Options = { readonly pool: Pool; readonly sealer: Sealer; readonly log: Logger };

/** One try at storing a token set again and again ends after this long, so a silent Postgres counts as failing. */
const TRY_MS = 2_000;
const TRY_EVERY_MS = 200;

/** How long an authorization may take, from the redirect to the callback. */
const STATE_TTL_S = 600;

/**
 * The value, or undefined when its seal is damaged or belongs to another row (`seal.format`, `seal.auth_failed`,
 * `seal.too_large`): the caller deletes that row. An unknown key id is a key ring that lacks a key, not a bad row, so
 * it throws `store.unavailable` and the row survives.
 */
function opened<V>(log: Logger, kind: "state" | "session", open: () => unknown): V | undefined {
  try {
    return open() as V;
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    if (error.code === "seal.unknown_kid") {
      log.warn("oauth.unseal_key_missing", { kind });
      throw new StoreError("store.unavailable", { cause: error });
    }
    log.warn("oauth.unseal_failed", { kind });
    return undefined;
  }
}

/** `store`, whose every failure is a StoreError: one that is not yet becomes the cause of `store.unavailable`. */
export function failingAsStore<S extends Record<string, (...args: never[]) => Promise<unknown>>>(store: S): S {
  const guarded = Object.entries(store).map(([name, call]) => [
    name,
    async (...args: never[]) => {
      try {
        return await call(...args);
      } catch (error) {
        throw error instanceof StoreError ? error : new StoreError("store.unavailable", { cause: error });
      }
    },
  ]);
  return Object.fromEntries(guarded) as S;
}

/** The state store, plus API housekeeping's sweep: an abandoned login never reaches `del`. */
export type OAuthStateStore<V> = SealedStore<V> & {
  readonly sweep: (options?: { readonly signal?: AbortSignal }) => Promise<number>;
};

export function createOAuthStateStore<V>(options: Options): OAuthStateStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  const context = (key: string) => sealedContext("app.oauth_state.sealed", key);
  const del = async (key: string, read?: { readonly signal?: AbortSignal }) => {
    await untilAbort(compile(pool, db.delete(oauthState).where(eq(oauthState.key, key))), read?.signal);
  };
  return failingAsStore({
    async get(key, read) {
      const rows = await untilAbort(
        compile<{ sealed: string }[]>(
          pool,
          db
            .select({ sealed: oauthState.sealed })
            .from(oauthState)
            .where(and(eq(oauthState.key, key), sql`${oauthState.expiresAt} > now()`)),
        ),
        read?.signal,
      );
      const sealed = rows[0]?.sealed;
      if (sealed === undefined) return undefined;
      const value = opened<V>(options.log, "state", () => options.sealer.unsealJson(sealed, context(key)));
      // Only the value that did not open: a newer one written meanwhile stays.
      if (value === undefined) {
        await compile(pool, db.delete(oauthState).where(and(eq(oauthState.key, key), eq(oauthState.sealed, sealed))));
      }
      return value;
    },
    async set(key, value) {
      const sealed = options.sealer.sealJson(value, context(key));
      await compile(pool, stateUpsert(db, key, sealed));
    },
    del,
    /**
     * Deletes expired state and returns the count. The API runs this at startup and hourly: with the ten-minute
     * TTL, healthy retention is about 70 minutes from creation. Outages extend it. Measure before adding an index.
     */
    async sweep(read) {
      const deleted = await untilAbort(
        compile<{ count: number }>(pool, db.delete(oauthState).where(sql`${oauthState.expiresAt} <= now()`)),
        read?.signal,
      );
      return deleted.count;
    },
  });
}

function stateUpsert(db: Db, key: string, sealed: string) {
  return db
    .insert(oauthState)
    .values({
      key,
      sealed,
      expiresAt: sql`now() + make_interval(secs => ${STATE_TTL_S}::int)`,
    })
    .onConflictDoUpdate({
      target: oauthState.key,
      set: { sealed: sql`excluded.sealed`, expiresAt: sql`excluded.expires_at` },
    });
}

/** The first success of `work`, or its last failure by `until`, on `performance.now()`'s clock. */
export async function keepTrying<T>(until: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  for (;;) {
    try {
      const left = Math.max(1, Math.ceil(until - performance.now()));
      return await work(AbortSignal.timeout(Math.min(TRY_MS, left)));
    } catch (error) {
      if (performance.now() + TRY_EVERY_MS > until) throw error;
      await Bun.sleep(TRY_EVERY_MS);
    }
  }
}

/** What the session store reads of a token set: the client key id the library bound it to (`authMethod.kid`). */
type BoundToKey = { readonly authMethod: { readonly method: string; readonly kid?: string } };

export type OAuthSessionStore<V> = SealedStore<V> & {
  /** The ciphertext `value` was read from or last written as, landed or not. No two are alike, so it is a version. */
  versionOf(value: V): string | undefined;
  /** The version in the row, unopened. */
  current(did: string): Promise<string | undefined>;
  /**
   * Stores a sign-in's `value`: in place of the version in `known`, or in a new row when `known` is empty. When the
   * row holds something else, or what was known is gone (a sign-out, a deleted account), `store.superseded`.
   */
  setOver(did: string, known: readonly string[], value: V): Promise<void>;
  /**
   * Stores `value` in the row while it holds a version in `known`, trying again when Postgres fails, until `until` on
   * `performance.now()`'s clock or for one try's time.
   * `store.superseded` when the row holds something else or is gone: a newer sign-in or a sign-out came first.
   */
  renew(did: string, known: readonly string[], value: V, until?: number): Promise<void>;
  /** Deletes the row while it holds a version in `known`. */
  delKnown(did: string, known: readonly string[]): Promise<void>;
};

export function createOAuthSessionStore<V extends BoundToKey & object>(options: Options): OAuthSessionStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  const sealedAs = new WeakMap<V, string>();
  const context = (did: string) => sealedContext("app.oauth_session.sealed", did);
  const del = async (did: string, read?: { readonly signal?: AbortSignal }) => {
    await untilAbort(compile(pool, db.delete(oauthSession).where(eq(oauthSession.did, did))), read?.signal);
  };
  const delKnown = async (did: string, known: readonly string[]) => {
    if (known.length === 0) return;
    await compile(
      pool,
      db.delete(oauthSession).where(and(eq(oauthSession.did, did), inArray(oauthSession.sealed, [...known]))),
    );
  };
  /** The row for `value`, whose version is known before any of it reaches Postgres. */
  const rowOf = (did: string, value: V) => {
    const sealed = options.sealer.sealJson(value, context(did));
    sealedAs.set(value, sealed);
    return { did, sealed, clientKid: value.authMethod.kid ?? "", updatedAt: sql`now()` };
  };
  const written = {
    sealed: sql`excluded.sealed`,
    clientKid: sql`excluded.client_kid`,
    updatedAt: sql`excluded.updated_at`,
  };
  const store = failingAsStore({
    async get(did, read) {
      const rows = await untilAbort(
        compile<{ sealed: string }[]>(
          pool,
          db.select({ sealed: oauthSession.sealed }).from(oauthSession).where(eq(oauthSession.did, did)),
        ),
        read?.signal,
      );
      const sealed = rows[0]?.sealed;
      if (sealed === undefined) return undefined;
      const value = opened<V>(options.log, "session", () => options.sealer.unsealJson(sealed, context(did)));
      // Only the value that did not open: a fresh token set another replica stored meanwhile stays.
      if (value === undefined) await delKnown(did, [sealed]);
      else sealedAs.set(value, sealed);
      return value;
    },
    async set(did, value) {
      await compile(
        pool,
        db
          .insert(oauthSession)
          .values(rowOf(did, value))
          .onConflictDoUpdate({ target: oauthSession.did, set: written }),
      );
    },
    del,
    delKnown,
    async current(did) {
      const rows = await compile<{ sealed: string }[]>(
        pool,
        db.select({ sealed: oauthSession.sealed }).from(oauthSession).where(eq(oauthSession.did, did)),
      );
      return rows[0]?.sealed;
    },
    async setOver(did, known, value) {
      const { sealed, clientKid, updatedAt } = rowOf(did, value);
      const stored = await compile<{ count: number }>(
        pool,
        known.length === 0
          ? db.insert(oauthSession).values({ did, sealed, clientKid, updatedAt }).onConflictDoNothing()
          : db
              .update(oauthSession)
              .set({ sealed, clientKid, updatedAt })
              .where(and(eq(oauthSession.did, did), inArray(oauthSession.sealed, [...known]))),
      );
      if (stored.count === 0) throw new StoreError("store.superseded");
    },
    async renew(did, known, value, until = performance.now() + TRY_MS) {
      const { sealed, clientKid, updatedAt } = rowOf(did, value);
      // Our own new version counts as stored: an earlier try may have landed although its answer was lost.
      const renewed = await keepTrying(until, (signal) =>
        untilAbort(
          compile<{ count: number }>(
            pool,
            db
              .update(oauthSession)
              .set({ sealed, clientKid, updatedAt })
              .where(and(eq(oauthSession.did, did), inArray(oauthSession.sealed, [...known, sealed]))),
          ),
          signal,
        ),
      );
      if (renewed.count === 0) throw new StoreError("store.superseded");
    },
  } satisfies Omit<OAuthSessionStore<V>, "versionOf">);
  return { ...store, versionOf: (value) => sealedAs.get(value) };
}

/** Whether a token set is stored for `did`. It reads no sealed value, so it takes no sealer. */
export async function oauthSessionExists(pool: Pool, did: string): Promise<boolean> {
  const rows = await compile<unknown[]>(
    pool,
    createDb(pool).select({ did: oauthSession.did }).from(oauthSession).where(eq(oauthSession.did, did)),
  );
  return rows.length === 1;
}

/** Every member with a stored token set. */
export async function oauthSessionDids(pool: Pool): Promise<readonly Did[]> {
  const rows = await compile<{ did: Did }[]>(
    pool,
    createDb(pool).select({ did: oauthSession.did }).from(oauthSession).orderBy(oauthSession.did),
  );
  return rows.map((row) => row.did);
}

export async function grantsNotRefreshedSince(
  pool: Pool,
  dids: readonly string[],
  olderThanS: number,
  limit: number,
): Promise<string[]> {
  if (dids.length === 0) return [];
  const rows = await compile<{ did: string }[]>(
    pool,
    createDb(pool)
      .select({ did: oauthSession.did })
      .from(oauthSession)
      .where(
        and(
          inArray(oauthSession.did, [...dids]),
          sql`${oauthSession.updatedAt} < now() - make_interval(secs => ${olderThanS}::int)`,
        ),
      )
      .orderBy(asc(oauthSession.updatedAt))
      .limit(limit),
  );
  return rows.map((row) => row.did);
}

/** The accounts whose token set was last stored more than `ageS` seconds ago. */
export async function grantsOlderThan(pool: Pool, ageS: number): Promise<string[]> {
  const rows = await compile<{ did: string }[]>(
    pool,
    createDb(pool)
      .select({ did: oauthSession.did })
      .from(oauthSession)
      .where(sql`${oauthSession.updatedAt} < now() - make_interval(secs => ${ageS}::int)`),
  );
  return rows.map((row) => row.did);
}
