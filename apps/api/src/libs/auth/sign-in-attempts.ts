// One sign-in at a time per browser, so that two answers under way cannot give it two accounts, whichever lands last. A
// browser is known by its sign-in nonce, which web keeps the same from one start to the next. A start ends the sign-in
// open before it, and a callback signs in only while its own is the open one. Both happen under the browser's lock, in
// the database the sessions are in.
// The row is Better Auth's verification table's, for an hour: the nonce's hash, the open sign-in, and the sessions it
// started from and made.
// Better Auth deletes the expired ones. The statement that stores a grant asks again (migration sign_in_races).
import { session, verification } from "@unset-sh/db/auth-schema";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Did } from "../../shared/identity/index.ts";
import { browserKey } from "../atproto/oauth/grant.ts";
import { LockNamespace } from "../postgres/lock.ts";
import type { AuthDatabase } from "./database.ts";

/**
 * Longer than a started sign-in can still come back (oauth-stores.ts, ten minutes). A new session's first use must come
 * within it too, as nothing else says what the browser did in between.
 */
export const KEPT_S = 60 * 60;

/**
 * `attempt`: none for a sign-in that an earlier release started. `session`: the one this sign-in made or kept. `using`:
 * the one the browser had as it started.
 */
type Open = { readonly attempt?: string | undefined; readonly session?: string; readonly using?: string };
/** A sign-in's name among its browser's, and when it started, by Postgres's clock. */
export type Started = { readonly attempt: string; readonly startedAt: string };
/** What a session's first use finds: it is this browser's, it is over, or it was made for another and ends. */
export type Arrival = "arrived" | "over" | "other_browser";
type Tx = Parameters<Parameters<AuthDatabase["db"]["transaction"]>[0]>[0];

export type SignInAttempts = {
  /**
   * Starts a sign-in in the browser with `nonce`, and names it. The one open before can sign in no more. `held` is the id
   * of the session the browser sent. When the one before has made another session, its answer was on the way as this
   * start left. If the browser has not used that session yet, it ends here. If it has, it stays, and a start that brings
   * no session is the late one: undefined, and nothing changes, as whoever is signed in signs out first.
   */
  begin(nonce: string, held: string | undefined): Promise<Started | undefined>;
  /**
   * The first use of the session `id`, by a browser that sends `nonce` with it; undefined, it has none. Only the browser
   * the session was made for, whose nonce is still the same, gets it, and only within an hour (`KEPT_S`) and while its
   * sign-in is known here: later nobody can say what happened since. Any other nonce means that something happened in
   * between: the browser signed out, or another page's answer gave it a new one, under which it may have signed in. So the
   * session ends, and with it those of the present nonce, whose cookie it has just replaced. After its first use nothing
   * looks at the nonce again.
   * In its own browser: a session this one was signed in again from ends, and a late start finds this one in use. One that
   * was over before ends nothing.
   */
  arrive(id: string, nonce: string | undefined): Promise<Arrival>;
  /**
   * For a browser that signs out: the open sign-in can sign in no more, and a session it made or started from that the
   * browser does not send ends, used or not.
   */
  end(nonce: string, held: string | undefined): Promise<void>;
  /**
   * Whether `attempt` is the open sign-in of the browser with `nonce` and has signed nobody in. One without a name began
   * on an earlier release, and is open while the browser has started none here.
   */
  isOpen(nonce: string, attempt: string | undefined): Promise<boolean>;
  /**
   * The same, and from then on `attempt` has signed in with the session `id`. `expired`: `from`, the session it was asked
   * from, is over.
   */
  admit(nonce: string, attempt: string | undefined, id: string, from?: string): Promise<"ok" | "replaced" | "expired">;
  /** Whether the browser has started another sign-in, or signed out, since `attempt` was admitted. */
  overtaken(nonce: string, attempt: string | undefined): Promise<boolean>;
  /** Whether `did`'s deletion was asked for since the sign-in that `startedAt` then; unknown, it can be ten minutes old. */
  deletedSince(did: Did, startedAt: string | undefined): Promise<boolean>;
};

const isTheOpenOne = (open: Open | undefined, attempt: string | undefined): boolean =>
  open?.attempt === attempt && open?.session === undefined;

export function createSignInAttempts({ db }: AuthDatabase): SignInAttempts {
  const read = async (tx: Pick<Tx, "select">, key: string): Promise<Open | undefined> => {
    const [row] = await tx
      .select({ value: verification.value })
      .from(verification)
      .where(and(eq(verification.identifier, key), gt(verification.expiresAt, sql`clock_timestamp()`)));
    return row === undefined ? undefined : (JSON.parse(row.value) as Open);
  };
  const write = async (tx: Tx, key: string, open: Open): Promise<void> => {
    await tx.delete(verification).where(eq(verification.identifier, key));
    const expiresAt = sql`clock_timestamp() + make_interval(secs => ${KEPT_S}::int)`;
    await tx.insert(verification).values({ identifier: key, value: JSON.stringify(open), expiresAt });
  };
  const locked = <T>(key: string, work: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LockNamespace.signInAttempts}::int4, hashtext(${key}))`);
      return work(tx);
    });
  /** Whose the session `id` is, if it lasts and the browser has used it. One it has not used is over from here on. */
  const inUse = async (tx: Tx, id: string): Promise<string | undefined> => {
    // One statement, so a first use at this moment comes before it and is seen, or after it and finds no session.
    await tx.delete(session).where(and(eq(session.id, id), eq(session.arrived, false)));
    const [live] = await tx.select({ did: session.did }).from(session).where(lasting(id));
    return live?.did;
  };
  // The clock, not `now()`, which is when the transaction began: it may have waited for the browser's turn since.
  const lasting = (id: string) => and(eq(session.id, id), gt(session.expiresAt, sql`clock_timestamp()`));
  /**
   * Marks the session `id`, made for the browser `key` and not used yet, as used, and says whose it is. The hour it has
   * for that (`KEPT_S`) counts from its own beginning, as in the hourly pass (session-sweep.ts): what is known of the
   * browser is kept longer each time it starts or ends something.
   */
  const markUsed = async (tx: Tx, id: string, key: string): Promise<string | undefined> => {
    // Its time stays: that it arrived is no renewal, and a question that counts as no use can be the first.
    const used = { arrived: true, browser: null, updatedAt: sql`${session.updatedAt}` };
    const inTime = gt(session.createdAt, sql`clock_timestamp() - make_interval(secs => ${KEPT_S}::int)`);
    const here = and(lasting(id), eq(session.arrived, false), eq(session.browser, key), inTime);
    const [marked] = await tx.update(session).set(used).where(here).returning({ did: session.did });
    return marked?.did;
  };
  /** Ends the session `id`, made for another browser, unless its own has used it just now or it is over. */
  const refuse = async (tx: Pick<Tx, "delete" | "select">, id: string): Promise<Arrival> => {
    const unused = and(lasting(id), eq(session.arrived, false));
    if ((await tx.delete(session).where(unused).returning({ id: session.id })).length > 0) return "other_browser";
    return (await tx.select({ id: session.id }).from(session).where(lasting(id))).length > 0 ? "arrived" : "over";
  };
  /** The sessions the browser may have besides `id`: what its last sign-in made, and what it started from. */
  const others = (open: Open | undefined, id: string | undefined): string[] =>
    [...new Set([open?.session, open?.using])].filter((other) => other !== undefined && other !== id) as string[];
  const arrive: SignInAttempts["arrive"] = async (id, nonce) => {
    if (nonce === undefined) return refuse(db, id);
    const key = browserKey(nonce);
    return locked(key, async (tx) => {
      const before = await read(tx, key);
      const known = before?.session === id || before?.using === id;
      // First, as it holds the row: nothing ends for a session that is over, and none ends it while this decides.
      const did = known ? await markUsed(tx, id, key) : undefined;
      if (did === undefined) {
        const answer = await refuse(tx, id);
        if (answer !== "other_browser") return answer;
        const replaced = others(before, id);
        if (replaced.length > 0) await tx.delete(session).where(inArray(session.id, replaced));
        return answer;
      }
      if (before?.using === id) return "arrived";
      const answered = before?.session === id;
      let taken = false;
      for (const other of others(before, id)) {
        const whose = await inUse(tx, other);
        // Also the one this sign-in was started from: web ends that as the answer leaves, unless its try failed.
        if (whose === undefined) continue;
        await tx.delete(session).where(eq(session.id, other));
        taken ||= whose !== did;
      }
      if (taken) await tx.delete(session).where(eq(session.id, id));
      // Nobody is told a new name, so what was open is not any more, and a late start finds the session in use.
      await write(tx, key, { attempt: answered ? before.attempt : crypto.randomUUID(), session: id });
      return taken ? "over" : "arrived";
    });
  };
  const begin: SignInAttempts["begin"] = (nonce, held) =>
    locked(browserKey(nonce), async (tx) => {
      const before = await read(tx, browserKey(nonce));
      let signedIn = false;
      for (const other of others(before, held)) if ((await inUse(tx, other)) !== undefined) signedIn = true;
      if (signedIn && held === undefined) return undefined;
      const attempt = crypto.randomUUID();
      await write(tx, browserKey(nonce), { attempt, ...(held === undefined ? {} : { using: held }) });
      // The clock, not the transaction's start, which can be long before the lock was had.
      const [clock] = await tx.execute<{ at: string }>(sql`SELECT clock_timestamp()::text AS at`);
      if (clock === undefined) throw new Error("sign-in: Postgres gave no time");
      return { attempt, startedAt: clock.at };
    });
  return {
    begin,
    arrive,
    end: (nonce, held) =>
      locked(browserKey(nonce), async (tx) => {
        const before = await read(tx, browserKey(nonce));
        await tx.delete(session).where(inArray(session.id, others(before, held)));
        // Nobody is told the name of the one that is open then. The session signs out next, which can be its first use.
        await write(tx, browserKey(nonce), {
          attempt: crypto.randomUUID(),
          ...(held === undefined ? {} : { using: held }),
        });
      }),
    isOpen: async (nonce, attempt) => isTheOpenOne(await read(db, browserKey(nonce)), attempt),
    admit: (nonce, attempt, id, from) =>
      locked(browserKey(nonce), async (tx) => {
        const open = await read(tx, browserKey(nonce));
        if (!isTheOpenOne(open, attempt)) return "replaced";
        if (from !== undefined) {
          const live = await tx
            .select({ id: session.id })
            .from(session)
            .where(and(eq(session.id, from), gt(session.expiresAt, sql`now()`)));
          if (live.length === 0) return "expired";
        }
        await write(tx, browserKey(nonce), { ...open, attempt, session: id });
        return "ok";
      }),
    overtaken: async (nonce, attempt) => (await read(db, browserKey(nonce)))?.attempt !== attempt,
    async deletedSince(did, startedAt) {
      const noted = `deletion-asked:${createHash("sha256").update(did).digest("hex")}`;
      const since = sql`coalesce(${startedAt ?? null}::timestamptz, now() - interval '10 minutes')`;
      const found = await db
        .select({ id: verification.id })
        .from(verification)
        .where(and(eq(verification.identifier, noted), sql`${verification.value}::timestamptz >= ${since}`));
      return found.length > 0;
    },
  };
}
