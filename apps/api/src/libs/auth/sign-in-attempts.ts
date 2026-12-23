// One sign-in at a time per browser, so that two answers under way cannot give it two accounts, whichever lands last. A
// browser is known by its sign-in nonce, which web keeps the same from one start to the next. A start ends the sign-in
// open before it, and a callback signs in only while its own is the open one. Both happen under the browser's lock, in
// the database the sessions are in.
// The row is Better Auth's verification table's: the nonce's hash, the open sign-in and the session it made, for an hour.
// Better Auth deletes the expired ones.
import { createHash } from "node:crypto";
import { session, verification } from "@unset-sh/db/auth-schema";
import { and, eq, gt, sql } from "drizzle-orm";
import { LockNamespace } from "../postgres/lock.ts";
import type { AuthDatabase } from "./database.ts";

/** Longer than a started sign-in can still come back (oauth-stores.ts, ten minutes). */
const KEPT_S = 60 * 60;

/** `session`: the one this sign-in made or kept. */
type Open = { readonly attempt: string; readonly session?: string };
type Tx = Parameters<Parameters<AuthDatabase["db"]["transaction"]>[0]>[0];

export type SignInAttempts = {
  /**
   * Starts a sign-in in the browser with `nonce`, and names it. The one open before can sign in no more. When that one
   * has made a session the browser does not send, its answer is still on the way: the session ends here. `held` is the id
   * of the session the browser did send.
   */
  begin(nonce: string, held: string | undefined): Promise<string>;
  /**
   * Whether `attempt` is the open sign-in of the browser with `nonce` and has signed nobody in. One without a name began
   * on an earlier release, and is open while the browser has started none here.
   */
  isOpen(nonce: string, attempt: string | undefined): Promise<boolean>;
  /** The same, and from then on `attempt` has signed in with the session `id`. */
  admit(nonce: string, attempt: string | undefined, id: string): Promise<boolean>;
};

const keyOf = (nonce: string) => `sign-in-browser:${createHash("sha256").update(nonce).digest("hex")}`;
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
  return {
    begin: (nonce, held) =>
      locked(keyOf(nonce), async (tx) => {
        const before = await read(tx, keyOf(nonce));
        if (before?.session !== undefined && before.session !== held)
          await tx.delete(session).where(eq(session.id, before.session));
        const attempt = crypto.randomUUID();
        await write(tx, keyOf(nonce), { attempt });
        return attempt;
      }),
    isOpen: async (nonce, attempt) => isTheOpenOne(await read(db, keyOf(nonce)), attempt),
    admit: (nonce, attempt, id) =>
      locked(keyOf(nonce), async (tx) => {
        if (!isTheOpenOne(await read(tx, keyOf(nonce)), attempt)) return false;
        if (attempt !== undefined) await write(tx, keyOf(nonce), { attempt, session: id });
        return true;
      }),
  };
}
