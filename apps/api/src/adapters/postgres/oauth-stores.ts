// The OAuth client's state and session stores, in the get/set/del shape the library takes (`SimpleStore`). Each value
// is sealed with the context of its own row (sealed-columns.json), so a dump yields nothing usable and a value moved
// to another row does not open. A row whose seal is damaged or does not belong to it is deleted and reads as missing:
// an expired login for state, a new sign-in for a token set. A row sealed under a key id this process does not hold is
// kept and the read fails as unavailable, because a corrected key ring would open it. Database errors are thrown; the
// library surfaces them as a failed sign-in.
import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import { AppError } from "../../shared/errors/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { SealError, type Sealer } from "@unset-sh/seal";
import { compile, createDb, type Db, erasedMember, oauthSession, oauthState } from "@unset-sh/db";
import type { Pool } from "./pool.ts";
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
 * The query's result, run only while `signal` (the caller's deadline) has not fired. A query is lazy until awaited, so
 * one past its deadline never takes a connection; one running when it fires is cancelled on the server. Either way
 * the caller gets http.deadline.
 */
async function untilAbort<T>(query: PromiseLike<T> & { cancel(): unknown }, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return await query;
  if (signal.aborted) {
    query.cancel();
    throw new AppError("http.deadline");
  }
  // Bun's cancel() returns the rejecting query; an abort listener must not return that thenable to EventTarget.
  const onAbort = () => {
    query.cancel();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await query;
  } catch (error) {
    throw signal.aborted ? new AppError("http.deadline", { cause: error }) : error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** How long an authorization may take, from the redirect to the callback. */
const STATE_TTL_S = 600;

/**
 * The value, or undefined when its seal is damaged or belongs to another row (`seal.format`, `seal.auth_failed`,
 * `seal.too_large`): the caller deletes that row. An unknown key id is a key ring that lacks a key, not a bad row, so
 * it throws `service.unavailable` and the row survives. Any other error is thrown as it is.
 */
function opened<V>(log: Logger, kind: "state" | "session", open: () => unknown): V | undefined {
  try {
    return open() as V;
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    if (error.code === "seal.unknown_kid") {
      log.warn("oauth.unseal_key_missing", { kind });
      throw new AppError("service.unavailable", { cause: error });
    }
    log.warn("oauth.unseal_failed", { kind });
    return undefined;
  }
}

/** The state store, plus API housekeeping's sweep: an abandoned login never reaches `del`. */
export type OAuthStateStore<V> = SealedStore<V> & {
  sweep(options?: { readonly signal?: AbortSignal }): Promise<number>;
};

export function createOAuthStateStore<V>(options: Options): OAuthStateStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  const context = (key: string) => sealedContext("app.oauth_state.sealed", key);
  const del = async (key: string, read?: { readonly signal?: AbortSignal }) => {
    await untilAbort(compile(pool, db.delete(oauthState).where(eq(oauthState.key, key))), read?.signal);
  };
  return {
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
  };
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

/** What the session store reads of a token set: the client key id the library bound it to (`authMethod.kid`). */
type BoundToKey = { readonly authMethod: { readonly method: string; readonly kid?: string } };

export function createOAuthSessionStore<V extends BoundToKey>(options: Options): SealedStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  const context = (did: string) => sealedContext("app.oauth_session.sealed", did);
  const del = async (did: string, read?: { readonly signal?: AbortSignal }) => {
    await untilAbort(compile(pool, db.delete(oauthSession).where(eq(oauthSession.did, did))), read?.signal);
  };
  return {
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
      if (value === undefined) {
        await compile(
          pool,
          db.delete(oauthSession).where(and(eq(oauthSession.did, did), eq(oauthSession.sealed, sealed))),
        );
      }
      return value;
    },
    async set(did, value) {
      const sealed = options.sealer.sealJson(value, context(did));
      // A new grant, not a refresh: an account that deleted its unset.sh account is back, so search lists it again.
      // Erasure ends the grant after it records the deletion, so only a sign-in after it finds no grant here.
      await compile(
        pool,
        db
          .delete(erasedMember)
          .where(
            and(
              eq(erasedMember.did, did),
              notExists(db.select({ did: oauthSession.did }).from(oauthSession).where(eq(oauthSession.did, did))),
            ),
          ),
      );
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
    },
    del,
  };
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
