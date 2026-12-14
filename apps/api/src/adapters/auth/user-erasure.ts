// A member's erasure as one unit over Better Auth's tables: the member found from their user, everything else erased
// (domains/account/erasure.ts), then their verification rows. Account deletion runs it in `deleteUser`'s
// `beforeDelete` (better-auth.ts); the hourly retry runs it for an erasure that stopped part-way, then deletes the user,
// whose foreign keys take its sessions, accounts, passkeys, two-factor rows and agent tokens and consents.
import { and, eq, lt } from "drizzle-orm";
import type { ErasedMember, ErasedMembers } from "../../domains/account/erasure.ts";
import { ErasureIncomplete } from "../../domains/account/erasure.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import {
  codeDayKey,
  codeFailuresKey,
  chatResetKey,
  emailCodeKey,
  forgetVerifications,
  stepUpKey,
} from "./better-auth.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import type { AuthDatabase } from "./database.ts";
import * as schema from "./schema.ts";

/** How long an erasure may take: chat-admin's 5 s, the grant's revoke and the authorization engine, with room. */
const ERASE_DEADLINE_MS = 20_000;
/** An erasure younger than this may still be running in its request, so the retry leaves it. */
const RETRY_AFTER_MS = 15 * 60 * 1000;
/** Erasures retried per run; the rest wait for the next, so one run stays within its deadline. */
const RETRIES_PER_RUN = 20;

export type EraseRest = (member: ErasedMember, deadline: AbortSignal) => Promise<void>;

export function createUserErasure(database: AuthDatabase, eraseRest: EraseRest) {
  const { db } = database;
  /** The member behind a Better Auth user: their DID from the atproto account, and every session id they have. */
  async function memberOf(userId: string): Promise<ErasedMember> {
    const [linked] = await db
      .select({ did: schema.account.accountId })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, PROVIDER_ID)));
    const did = parseDid(linked?.did ?? "");
    // Every user is created with its atproto account (atproto-plugin.ts `atprotoCallback`); one without is refused.
    if (did === null) throw new Error("erase: the user has no atproto account");
    const sessions = await db
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.userId, userId));
    return { userId, did, sessionIds: sessions.map((row) => row.id) };
  }
  /**
   * Erases everything about the user but the user row, within ERASE_DEADLINE_MS and `signal`; throws ErasureIncomplete
   * naming the step that did not finish.
   */
  return async function eraseUser(userId: string, signal?: AbortSignal): Promise<void> {
    const member = await memberOf(userId);
    const deadline = AbortSignal.timeout(ERASE_DEADLINE_MS);
    await eraseRest(member, signal === undefined ? deadline : AbortSignal.any([signal, deadline]));
    // Registration challenges last five minutes and are not looked for here.
    const keys = [
      ...member.sessionIds.flatMap((id) => [stepUpKey(id), chatResetKey(id), emailCodeKey(id)]),
      codeFailuresKey(userId),
      codeDayKey(userId),
    ];
    await forgetVerifications(db, userId, keys);
  };
}

export type ErasureRetryOptions = {
  readonly database: AuthDatabase;
  readonly eraseUser: ReturnType<typeof createUserErasure>;
  readonly erased: ErasedMembers;
  readonly log: Logger;
  readonly now?: () => Date;
};

/**
 * Finishes erasures that stopped part-way: each DID erased over 15 minutes ago whose Better Auth user is older than the
 * erasure. A member who signed up again after a finished erasure has a newer user and is never touched; one who signed
 * in again on the old user is no longer listed. Answers how many it finished; a failure is logged by step and retried
 * next run.
 */
export function createErasureRetry({ database, eraseUser, erased, log, now = () => new Date() }: ErasureRetryOptions) {
  const { db } = database;
  const staleUser = (did: Did, erasedAt: Date) =>
    db
      .select({ id: schema.user.id })
      .from(schema.user)
      .innerJoin(schema.account, eq(schema.account.userId, schema.user.id))
      .where(
        and(
          eq(schema.account.providerId, PROVIDER_ID),
          eq(schema.account.accountId, did),
          lt(schema.user.createdAt, erasedAt),
        ),
      );
  return async (options: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    const pending = await erased.pending(new Date(now().getTime() - RETRY_AFTER_MS), RETRIES_PER_RUN);
    let finished = 0;
    for (const { did } of pending) {
      if (signal.aborted) break;
      const erasedAt = await erased.erasedAt(did);
      if (erasedAt === null) continue;
      const [user] = await staleUser(did, erasedAt);
      if (user === undefined) continue;
      try {
        await eraseUser(user.id, signal);
        await db.delete(schema.user).where(eq(schema.user.id, user.id));
        finished += 1;
      } catch (error) {
        log.warn("account.erasure_retry_failed", {
          reason: error instanceof ErasureIncomplete ? error.step : "user",
        });
      }
    }
    return finished;
  };
}
