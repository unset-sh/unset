// The OAuth client's state and session stores, in the get/set/del shape the library takes (`SimpleStore`). Each value
// is sealed with the context of its own row (jwe-row.ts), so a dump yields nothing usable and a value moved
// to another row does not open. A row that does not open is kept and the read fails as unavailable: a wrong key and a
// damaged value look alike, and a corrected key ring would open the first. A member's next sign-in, or their last
// sign-out, sets theirs aside as it is (`app.replaced_grant`), where it is ended if it opens within a week.
// Every other failure is thrown as `store.unavailable` too, whatever the driver threw: the library deletes a token set
// on any TypeError it meets.
import type { Did } from "../../shared/identity/index.ts";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Logger } from "../../shared/log/index.ts";
import type { JweSealer } from "@unset-sh/seal";
import { compile, createDb, type Db, oauthSession, oauthState, replacedGrant } from "@unset-sh/db";
import type { Pool } from "./pool.ts";
import { StoreError } from "../../shared/store-error.ts";
import { untilAbort } from "./until-abort.ts";
import { ownedKey } from "./sealed-columns.ts";
import { createJweRows, isMarked, type JweRow, whyClosed } from "./jwe-row.ts";

/**
 * `get`'s second argument is the simple-store `GetOptions` (`{ signal?: AbortSignal }`). The library passes `set` and
 * `del` no options; `del`'s optional signal is ours, the deadline of a caller outside the library (sign-out's fallback delete).
 */
export type SealedStore<V> = {
  get(key: string, options?: { readonly signal?: AbortSignal }): Promise<V | undefined>;
  set(key: string, value: V): Promise<void>;
  del(key: string, options?: { readonly signal?: AbortSignal }): Promise<void>;
};
type Options = { readonly pool: Pool; readonly sealer: JweSealer; readonly log: Logger };

/** One try at storing a token set again and again ends after this long, so a silent Postgres counts as failing. */
const TRY_MS = 2_000;
const TRY_EVERY_MS = 200;

/** How long an authorization may take, from the redirect to the callback. */
const STATE_TTL_S = 600;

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
  /** The value, removed in the same statement: of two callers at once, one gets it. */
  take(key: string): Promise<V | undefined>;
  readonly sweep: (options?: { readonly signal?: AbortSignal }) => Promise<number>;
};

export function createOAuthStateStore<V>(options: Options): OAuthStateStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  const rows = createJweRows<V>({ kind: "state", sealer: options.sealer, log: options.log });
  /** A sign-in an earlier release started is over: its browser starts another. */
  const openedState = (key: string, row: JweRow | undefined) =>
    row === undefined || !isMarked(row.sealed) ? undefined : rows.open(key, row);
  const del = async (key: string, read?: { readonly signal?: AbortSignal }) => {
    await untilAbort(compile(pool, db.delete(oauthState).where(eq(oauthState.key, key))), read?.signal);
  };
  return failingAsStore({
    async get(key, read) {
      const [row] = await untilAbort(
        compile<JweRow[]>(
          pool,
          db
            .select({ sealed: oauthState.sealed, jwe: oauthState.jwe })
            .from(oauthState)
            .where(and(eq(oauthState.key, key), sql`${oauthState.expiresAt} > now()`)),
        ),
        read?.signal,
      );
      return openedState(key, row);
    },
    async take(key) {
      const [row] = await compile<JweRow[]>(
        pool,
        db
          .delete(oauthState)
          .where(and(eq(oauthState.key, key), sql`${oauthState.expiresAt} > now()`))
          .returning({ sealed: oauthState.sealed, jwe: oauthState.jwe }),
      );
      return openedState(key, row);
    },
    async set(key, value) {
      await compile(pool, stateUpsert(db, key, await rows.seal(key, value)));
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

function stateUpsert(db: Db, key: string, value: { readonly sealed: string; readonly jwe: string }) {
  return db
    .insert(oauthState)
    .values({
      key,
      ...value,
      expiresAt: sql`now() + make_interval(secs => ${STATE_TTL_S}::int)`,
    })
    .onConflictDoUpdate({
      target: oauthState.key,
      set: { sealed: sql`excluded.sealed`, jwe: sql`excluded.jwe`, expiresAt: sql`excluded.expires_at` },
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
type BoundToKey = {
  readonly authMethod: { readonly method: string; readonly kid?: string };
  /** Its `iss` is the server that gave it. */
  readonly tokenSet?: object;
};
const issuerOf = ({ tokenSet = {} }: BoundToKey): string | null =>
  "iss" in tokenSet && typeof tokenSet.iss === "string" ? tokenSet.iss : null;
/**
 * How many replaced grants of one account wait at most: the oldest beyond them are forgotten when another comes. A member
 * signs in again now and then, and one whose server ends nothing can do so without end.
 */
const WAITING_PER_ACCOUNT = 5;

/**
 * A stored token set as a sign-in finds it: its version, and its value, unless an earlier release wrote it or it is
 * `unopened`, and then as it is stored.
 */
export type Replaceable<V> = {
  readonly version: string;
  readonly value: V | undefined;
  readonly unopened?: { readonly jwe: string; readonly reason: "key_missing" | "unreadable" };
};

/** What a sign-in shows to store its grant: it is asked for in the statement that stores it (migration sign_in_races). */
export type Admission = {
  /** The browser it is for (grant.ts `browserKey`), and its name among that one's, if it has one. */
  readonly browser: string;
  readonly attempt: string | undefined;
  /** The id of the session it made or kept. */
  readonly session: string;
};

export type OAuthSessionStore<V> = SealedStore<V> & {
  /** The mark `value` was read with or last written with, landed or not. No two are alike, so it is a version. */
  versionOf(value: V): string | undefined;
  /** The version in the row, unopened. */
  current(did: string): Promise<string | undefined>;
  /** What a sign-in is about to replace. */
  replaceable(did: string): Promise<Replaceable<V> | undefined>;
  /**
   * Stores a sign-in's `value`: in place of `over`, or in a new row without one. What `over` holds goes to
   * `app.replaced_grant` in the same statement, where it waits to be ended. When the row holds something else, or
   * `over` is gone (a sign-out, a deleted account), or the account is being deleted or gone, or `admission` no longer
   * holds (another sign-in in that browser, a sign-out, a deletion since), `store.superseded`.
   */
  setOver(did: string, over: Replaceable<V> | undefined, value: V, admission: Admission): Promise<void>;
  /**
   * Takes `old` out of use, in one statement: its row goes, and what it holds to `app.replaced_grant`, where it can only be
   * ended. Answers its id there. `store.superseded` when the row holds something else or is gone.
   */
  retire(did: string, old: Replaceable<V>): Promise<string>;
  /**
   * Stores `value` in the row while it holds a version in `known`, trying again when Postgres fails, until `until` on
   * `performance.now()`'s clock or for one try's time.
   * `store.superseded` when the row holds something else or is gone: a newer sign-in or a sign-out came first.
   */
  renew(did: string, known: readonly string[], value: V, until?: number): Promise<void>;
  /** Deletes the row while it holds a version in `known`. */
  delKnown(did: string, known: readonly string[]): Promise<void>;
};

/** Whether the sign-in still may store a grant for `did`, from here until the write commits (`sign_in_races`). */
const admitted = (did: string, { browser, attempt, session }: Admission) =>
  sql`app.admits_grant(${did}, ${browser}, ${attempt ?? null}, ${session}::uuid)`;

export function createOAuthSessionStore<V extends BoundToKey & object>(options: Options): OAuthSessionStore<V> {
  const { pool } = options;
  const db = createDb(pool);
  const sealedAs = new WeakMap<V, string>();
  const stored = createJweRows<V>({ kind: "session", sealer: options.sealer, log: options.log });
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
  /** The columns for `value`, whose version is known before any of it reaches Postgres. */
  const columnsOf = async (did: string, value: V) => {
    const { sealed, jwe } = await stored.seal(did, value);
    sealedAs.set(value, sealed);
    return { sealed, jwe, clientKid: value.authMethod.kid ?? "", updatedAt: sql`now()` };
  };
  const replacedRows = createJweRows<V>({ kind: "replaced", sealer: options.sealer, log: options.log });
  /** The change of `did`'s row from `version`, for `keepingForItsEnd`: to `columns`, or away. */
  const replacing = (
    did: string,
    version: string,
    columns: Awaited<ReturnType<typeof columnsOf>>,
    admission: Admission,
  ) =>
    db.$with("changed").as(
      db
        .update(oauthSession)
        .set(columns)
        .where(and(eq(oauthSession.did, did), eq(oauthSession.sealed, version), admitted(did, admission)))
        .returning({ did: oauthSession.did }),
    );
  const removing = (did: string, version: string) =>
    db.$with("changed").as(
      db
        .delete(oauthSession)
        .where(and(eq(oauthSession.did, did), eq(oauthSession.sealed, version)))
        .returning({ did: oauthSession.did }),
    );
  /**
   * `changed` and, if it changed a row, what `old` holds with those that wait for their end, under a new id. The oldest of
   * the account's go when they are more than one account may have, so no member fills the hourly cleanup.
   */
  const keepingForItsEnd = async (did: string, old: Replaceable<V>, changed: ReturnType<typeof replacing>) => {
    const id = crypto.randomUUID();
    const jwe = old.value === undefined ? null : await replacedRows.sealJwe(ownedKey(did, id), old.value);
    const dropped = db.$with("dropped").as(
      db
        .delete(replacedGrant)
        .where(
          and(
            sql`${replacedGrant.id} IN (SELECT id FROM app.replaced_grant WHERE did = ${did}
              ORDER BY replaced_at DESC, id OFFSET ${WAITING_PER_ACCOUNT - 1}::int)`,
            sql`EXISTS (SELECT FROM ${changed})`,
          ),
        )
        .returning({ id: replacedGrant.id }),
    );
    const kept = db.$with("kept").as(
      db
        .insert(replacedGrant)
        .select(
          db
            .select({
              id: sql<string>`${id}::uuid`.as("id"),
              did: changed.did,
              jwe: sql<string>`${jwe}::types.jwe`.as("jwe"),
              replacedAt: sql<Date>`now()`.as("replaced_at"),
              storedJwe: sql<string>`${old.unopened?.jwe ?? null}::types.jwe`.as("stored_jwe"),
              triedAt: sql<Date>`NULL::timestamptz`.as("tried_at"),
              server: sql<string>`${old.value === undefined ? null : issuerOf(old.value)}::text`.as("server"),
            })
            .from(changed),
        )
        .returning({ id: replacedGrant.id }),
    );
    const [done] = await compile<{ count: number; dropped: number }[]>(
      pool,
      db
        .with(changed, dropped, kept)
        .select({
          count: sql<number>`(SELECT count(*)::int FROM ${kept})`.as("count"),
          dropped: sql<number>`(SELECT count(*)::int FROM ${dropped})`.as("dropped"),
        })
        .from(sql`(SELECT) AS one_row`),
    );
    const { count, dropped: forgotten } = done ?? { count: 0, dropped: 0 };
    if (forgotten > 0) options.log.warn("oauth.grants_given_up", { count: forgotten });
    if (count > 0 && old.unopened !== undefined)
      options.log.error("oauth.grant_set_aside", { reason: old.unopened.reason });
    return { id, count };
  };
  const replaceRow = async (
    did: string,
    columns: Awaited<ReturnType<typeof columnsOf>>,
    over: Replaceable<V>,
    admission: Admission,
  ) => {
    if (over.value !== undefined || over.unopened !== undefined)
      return keepingForItsEnd(did, over, replacing(did, over.version, columns, admission));
    // What an earlier release wrote is not read, so it cannot be ended at its server.
    const same = and(eq(oauthSession.did, did), eq(oauthSession.sealed, over.version), admitted(did, admission));
    return compile<{ count: number }>(pool, db.update(oauthSession).set(columns).where(same));
  };
  const written = {
    sealed: sql`excluded.sealed`,
    jwe: sql`excluded.jwe`,
    clientKid: sql`excluded.client_kid`,
    updatedAt: sql`excluded.updated_at`,
  };
  const rowFor = async (did: string, signal?: AbortSignal): Promise<JweRow | undefined> => {
    const query = db
      .select({ sealed: oauthSession.sealed, jwe: oauthSession.jwe })
      .from(oauthSession)
      .where(eq(oauthSession.did, did));
    return (await untilAbort(compile<JweRow[]>(pool, query), signal))[0];
  };
  const store = failingAsStore({
    async get(did, read) {
      const row = await rowFor(did, read?.signal);
      if (row === undefined) return undefined;
      const value = await stored.open(did, row);
      sealedAs.set(value, row.sealed);
      return value;
    },
    async set(did, value) {
      await compile(
        pool,
        db
          .insert(oauthSession)
          .values({ did, ...(await columnsOf(did, value)) })
          .onConflictDoUpdate({ target: oauthSession.did, set: written }),
      );
    },
    async replaceable(did) {
      const row = await rowFor(did);
      if (row === undefined) return undefined;
      const version = row.sealed;
      if (row.jwe === null || !isMarked(version)) return { version, value: undefined };
      try {
        return { version, value: await stored.openJwe(did, row.jwe) };
      } catch (error) {
        const reason = whyClosed(error);
        if (reason === undefined) throw error;
        return { version, value: undefined, unopened: { jwe: row.jwe, reason } };
      }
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
    async retire(did, old) {
      const { id, count } = await keepingForItsEnd(did, old, removing(did, old.version));
      if (count === 0) throw new StoreError("store.superseded");
      return id;
    },
    async setOver(did, over, value, admission) {
      const columns = await columnsOf(did, value);
      const landed =
        over === undefined
          ? await compile<{ count: number }>(
              pool,
              db
                .insert(oauthSession)
                .select(
                  db
                    .select({
                      did: sql<string>`${did}::types.did`.as("did"),
                      sealed: sql<string>`${columns.sealed}::types.sealed`.as("sealed"),
                      jwe: sql<string>`${columns.jwe}::types.jwe`.as("jwe"),
                      clientKid: sql<string>`${columns.clientKid}::text`.as("client_kid"),
                      updatedAt: sql<Date>`now()`.as("updated_at"),
                    })
                    .from(sql`(SELECT) AS one_row`)
                    .where(admitted(did, admission)),
                )
                .onConflictDoNothing(),
            )
          : await replaceRow(did, columns, over, admission);
      if (landed.count === 0) throw new StoreError("store.superseded");
    },
    async renew(did, known, value, until = performance.now() + TRY_MS) {
      const columns = await columnsOf(did, value);
      // Our own new version counts as stored: an earlier try may have landed although its answer was lost.
      const renewed = await keepTrying(until, (signal) =>
        untilAbort(
          compile<{ count: number }>(
            pool,
            db
              .update(oauthSession)
              .set(columns)
              .where(and(eq(oauthSession.did, did), inArray(oauthSession.sealed, [...known, columns.sealed]))),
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

/** A grant's place in the hourly cleanup: by its last try there or, stored since, by that. */
const longestUntried = sql`greatest(${oauthSession.triedAt}, ${oauthSession.updatedAt}), ${oauthSession.did}`;

/** Puts `did`'s grant behind the others for the cleanup's next runs, in any process. */
export async function grantTried(pool: Pool, did: string): Promise<void> {
  await compile(
    pool,
    createDb(pool)
      .update(oauthSession)
      .set({ triedAt: sql`now()` })
      .where(eq(oauthSession.did, did)),
  );
}

/** Those of `dids` whose token set was last stored more than `olderThanS` seconds ago, the longest untried first. */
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
      .orderBy(longestUntried)
      .limit(limit),
  );
  return rows.map((row) => row.did);
}

/** The accounts whose token set was last stored more than `ageS` seconds ago, the longest untried first. */
export async function grantsOlderThan(pool: Pool, ageS: number): Promise<string[]> {
  const rows = await compile<{ did: string }[]>(
    pool,
    createDb(pool)
      .select({ did: oauthSession.did })
      .from(oauthSession)
      .where(sql`${oauthSession.updatedAt} < now() - make_interval(secs => ${ageS}::int)`)
      .orderBy(longestUntried),
  );
  return rows.map((row) => row.did);
}
