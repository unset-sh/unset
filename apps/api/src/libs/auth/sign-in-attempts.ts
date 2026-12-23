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

/** Longer than a started sign-in can still come back (oauth-stores.ts, ten minutes). */
const KEPT_S = 60 * 60;

/** `session`: the one this sign-in made or kept. `using`: the one the browser had as it started. */
type Open = { readonly attempt: string; readonly session?: string; readonly using?: string };
/** A sign-in's name among its browser's, and when it started, by Postgres's clock. */
export type Started = { readonly attempt: string; readonly startedAt: string };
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
   * The first use of the session `id`, by a browser that sends `nonce` with it. Two first visits at once give a browser two
   * nonces, one after the other, and a sign-in started with each. What the present one has open ends here: its sign-in,
   * and a session of it not used yet. When the browser has used one already, also one that is signing in again, the later
   * answer took its place unasked. Another account's: both sessions end. The same member's: the earlier one does, also
   * the one a member signed in again from. False
   * when `id` is over; one that was over before ends nothing.
   */
  arrive(id: string, nonce: string | undefined): Promise<boolean>;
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
      .where(and(eq(verification.identifier, key), gt(verification.expiresAt, sql`now()`)));
    return row === undefined ? undefined : (JSON.parse(row.value) as Open);
  };
  const write = async (tx: Tx, key: string, open: Open): Promise<void> => {
    await tx.delete(verification).where(eq(verification.identifier, key));
    const expiresAt = sql`now() + make_interval(secs => ${KEPT_S}::int)`;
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
    const [live] = await tx
      .select({ did: session.did })
      .from(session)
      .where(and(eq(session.id, id), gt(session.expiresAt, sql`now()`)));
    return live?.did;
  };
  /** Marks the session `id` as used, and says whose it is. Undefined when it is over. */
  const markUsed = async (tx: Pick<Tx, "update">, id: string): Promise<string | undefined> => {
    // Its time stays: that it arrived is no renewal, and a question that counts as no use can be the first.
    const used = { arrived: true, updatedAt: sql`${session.updatedAt}` };
    const lasts = and(eq(session.id, id), gt(session.expiresAt, sql`now()`));
    const [marked] = await tx.update(session).set(used).where(lasts).returning({ did: session.did });
    return marked?.did;
  };
  /** The sessions the browser may have besides `id`: what its last sign-in made, and what it started from. */
  const others = (open: Open | undefined, id: string | undefined): string[] =>
    [...new Set([open?.session, open?.using])].filter((other) => other !== undefined && other !== id) as string[];
  const arrive: SignInAttempts["arrive"] = async (id, nonce) => {
    if (nonce === undefined) return (await markUsed(db, id)) !== undefined;
    const key = browserKey(nonce);
    return locked(key, async (tx) => {
      // First, as it holds the row: nothing ends for a session that is over, and none ends it while this decides.
      const did = await markUsed(tx, id);
      if (did === undefined) return false;
      const before = await read(tx, key);
      if (before?.using === id) return true;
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
      return !taken;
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
        // Nobody is told the name of the one that is open then.
        await write(tx, browserKey(nonce), { attempt: crypto.randomUUID() });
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
        if (attempt !== undefined) await write(tx, browserKey(nonce), { ...open, attempt, session: id });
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
