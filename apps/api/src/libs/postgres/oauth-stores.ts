// The OAuth client's state and session stores, in the get/set/del shape the library takes (`SimpleStore`). Each value
// is sealed with the context of its own row (sealed-columns.json), so a dump yields nothing usable and a value moved
// to another row does not open. A row whose seal is damaged or does not belong to it is deleted and reads as missing:
// an expired login for state, a new sign-in for a token set. A row sealed under a key id this process does not hold is
// kept and the read fails as unavailable, because a corrected key ring would open it. Every other failure is thrown as
// `store.unavailable` too, whatever the driver threw: the library deletes a token set on any TypeError it meets.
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

/**
 * How long a renewed token set is offered to a Postgres that fails: less than another replica waits for the account's
 * lock (10 s, lock.ts), the last try included, and enough for a restart. Each try ends after `TRY_MS`, so a silent
 * server counts as failing.
 */
const RENEWAL_WRITE_MS = 7_000;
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

/** The first success of `work`, or its last failure once `RENEWAL_WRITE_MS` has passed. */
async function keepTrying<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const until = performance.now() + RENEWAL_WRITE_MS;
  for (;;) {
    try {
      return await work(AbortSignal.timeout(TRY_MS));
    } catch (error) {
      if (performance.now() + TRY_EVERY_MS > until) throw error;
      await Bun.sleep(TRY_EVERY_MS);
    }
  }
}

/** What the session store reads of a token set: the client key id the library bound it to (`authMethod.kid`). */
type BoundToKey = { readonly authMethod: { readonly method: string; readonly kid?: string } };

export type OAuthSessionStore<V> = SealedStore<V> & {
  /** Deletes the row only while it still holds `used`, a value `get` returned or `set` was given here. */
  delIfStored(did: string, used: V): Promise<void>;
  /**
   * Stores `value` in the row while it still holds `used`, trying again for `RENEWAL_WRITE_MS` when Postgres fails.
   * `store.superseded` when the row holds something else or is gone: a newer sign-in or a sign-out came first.
   */
  replaceIfStored(did: string, used: V, value: V): Promise<void>;
};

export function createOAuthSessionStore<V extends BoundToKey & object>(options: Options): OAuthSessionStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  /** The ciphertext each value was read from or stored as: no two are alike, so it names one stored version. */
  const sealedAs = new WeakMap<V, string>();
  const context = (did: string) => sealedContext("app.oauth_session.sealed", did);
  const del = async (did: string, read?: { readonly signal?: AbortSignal }) => {
    await untilAbort(compile(pool, db.delete(oauthSession).where(eq(oauthSession.did, did))), read?.signal);
  };
  /** The version `used` names in the table. */
  const versionOf = (used: V): string => {
    const sealed = sealedAs.get(used);
    if (sealed === undefined) throw new Error("oauth session store: a value this store never held");
    return sealed;
  };
  const delSealed = async (did: string, sealed: string) => {
    await compile(pool, db.delete(oauthSession).where(and(eq(oauthSession.did, did), eq(oauthSession.sealed, sealed))));
  };
  return failingAsStore({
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
      if (value === undefined) await delSealed(did, sealed);
      else sealedAs.set(value, sealed);
      return value;
    },
    async set(did, value) {
      const sealed = options.sealer.sealJson(value, context(did));
      await compile(
        pool,
        db
          .insert(oauthSession)
          .values({ did, sealed, clientKid: value.authMethod.kid ?? "", updatedAt: sql`now()` })
          .onConflictDoUpdate({
            target: oauthSession.did,
            set: {
              sealed: sql`excluded.sealed`,
              clientKid: sql`excluded.client_kid`,
              updatedAt: sql`excluded.updated_at`,
            },
          }),
      );
      sealedAs.set(value, sealed);
    },
    del,
    async delIfStored(did, used) {
      await delSealed(did, versionOf(used));
    },
    async replaceIfStored(did, used, value) {
      const before = versionOf(used);
      const sealed = options.sealer.sealJson(value, context(did));
      // Our own new version counts as stored: an earlier try may have landed although its answer was lost.
      const replaced = await keepTrying((signal) =>
        untilAbort(
          compile<{ count: number }>(
            pool,
            db
              .update(oauthSession)
              .set({ sealed, clientKid: value.authMethod.kid ?? "", updatedAt: sql`now()` })
              .where(and(eq(oauthSession.did, did), inArray(oauthSession.sealed, [before, sealed]))),
          ),
          signal,
        ),
      );
      if (replaced.count === 0) throw new StoreError("store.superseded");
      sealedAs.set(value, sealed);
    },
  });
}

/** Whether a token set is stored for `did`. It reads no sealed value, so it takes no sealer. */
export async function oauthSessionExists(pool: Pool, did: string): Promise<boolean> {
  const rows = await compile<unknown[]>(
    pool,
    createDb(pool).select({ did: oauthSession.did }).from(oauthSession).where(eq(oauthSession.did, did)),
  );
  return rows.length === 1;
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
