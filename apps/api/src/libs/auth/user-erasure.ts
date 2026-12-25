// A member's erasure as one unit over Better Auth's tables: the member found from their user, everything else erased
// (modules/account/erasure.ts), then their verification rows. Account deletion runs it in `deleteUser`'s
// `beforeDelete` (better-auth.ts); the hourly retry runs it for an erasure that stopped part-way, then deletes the user,
// whose foreign keys take its sessions, accounts, passkeys, two-factor rows and agent tokens and consents.
import { and, asc, eq, gte, isNull, lt, notExists, notInArray, sql } from "drizzle-orm";
import type { ErasedMember, ErasureId } from "../../modules/account/contracts.ts";
import type { ErasedMembers, ErasureKind } from "../../modules/account/erasure.ts";
import { ABANDONED_AFTER, ErasureIncomplete } from "../../modules/account/erasure.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import {
  codeDayKey,
  codeFailuresKey,
  codeMailSessionKey,
  codeSessionDayKey,
  chatResetKey,
  deletionRequestKey,
  recordsLeftKey,
  emailCodeKey,
  forgetVerifications,
  stepUpKey,
} from "./better-auth.ts";
import { placeholderEmail, PROVIDER_ID } from "./atproto-plugin.ts";
import type { AuthDatabase } from "./database.ts";
import { claimOfDeletion } from "./deletion-claim.ts";
import * as schema from "@unset-sh/db/auth-schema";

/** How long an erasure may take: chat-admin's 5 s, the grant's revoke and the authorization engine, with room. */
const ERASE_DEADLINE_MS = 20_000;
/** Erasures retried per run; the rest wait for the next, so one run stays within its deadline. */
const RETRIES_PER_RUN = 20;

export type EraseRest = (member: ErasedMember, deadline: AbortSignal) => Promise<void>;

/** An erasure on record, whose user may have lost the atproto account that says who they are. */
type OnRecord = { readonly id: ErasureId; readonly did: Did };

export function createUserErasure(database: AuthDatabase, eraseRest: EraseRest) {
  const { db } = database;
  async function didOf(userId: string): Promise<Did> {
    const [linked] = await db
      .select({ did: schema.account.accountId })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, PROVIDER_ID)));
    const did = parseDid(linked?.did ?? "");
    // Every user is created with its atproto account (atproto-plugin.ts `atprotoCallback`); one without is refused.
    if (did === null) throw new Error("erase: the user has no atproto account");
    return did;
  }
  /** The member behind a Better Auth user, with every session id they have. */
  async function memberOf(userId: string, begun?: OnRecord): Promise<ErasedMember> {
    const did = begun?.did ?? (await didOf(userId));
    const sessions = await db
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.userId, userId));
    return { userId, did, sessionIds: sessions.map((row) => row.id), ...(begun && { erasure: begun.id }) };
  }
  /**
   * Erases everything about the user but the user row, within ERASE_DEADLINE_MS and `signal`; throws ErasureIncomplete
   * naming the step that did not finish. `begun` is the erasure on record when the retry runs it.
   */
  return async function eraseUser(userId: string, signal?: AbortSignal, begun?: OnRecord): Promise<void> {
    const { request } = begun === undefined ? claimOfDeletion() : {};
    const member = { ...(await memberOf(userId, begun)), ...(request !== undefined && { request }) };
    const deadline = AbortSignal.timeout(ERASE_DEADLINE_MS);
    await eraseRest(member, signal === undefined ? deadline : AbortSignal.any([signal, deadline]));
    // Registration challenges last five minutes and are not looked for here.
    const keys = [
      ...member.sessionIds.flatMap((id) => [
        stepUpKey(id),
        chatResetKey(id),
        emailCodeKey(id),
        codeFailuresKey(id),
        codeSessionDayKey(id),
        codeMailSessionKey(id),
      ]),
      codeDayKey(userId),
      deletionRequestKey(userId),
      recordsLeftKey(userId),
    ];
    await forgetVerifications(db, userId, keys);
  };
}

/** Ends every session of a user, for the erasure's grant step. */
export function createSessionsEnd({ db }: AuthDatabase) {
  return async (userId: string): Promise<void> => {
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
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
 * Still an abandoned sign-up: no agreement to the terms, and no sign-in for ABANDONED_AFTER. Each sign-in touches the
 * atproto account's updatedAt (atproto-plugin.ts), which outlives the session that sign-out or the session sweep deletes.
 */
const stillAbandoned = () =>
  and(isNull(schema.user.legalAcceptedAt), lt(schema.account.updatedAt, sql`now() - ${ABANDONED_AFTER}::interval`));

/**
 * Finishes erasures that stopped part-way: the Better Auth user each due erasure is about is erased and deleted.
 * A member with another user signed up again, and an abandoned sign-up who signed in or agreed since the sweep queued
 * it came back: neither is touched, and the erasure is forgotten. An erasure whose user is gone is done. Answers how
 * many it finished; a failure is logged by step and try, and tried again later.
 */
export function createErasureRetry({ database, eraseUser, erased, log, now = () => new Date() }: ErasureRetryOptions) {
  const { db } = database;
  /**
   * The DID's user, with whether it is another than the erasure is about or (for an abandoned sign-up) came back since.
   * A deletion from before the user's id was kept with it (migration erasure_about) can be about the user of now or the
   * one before, and the times do not say: the API's clock wrote one and Postgres's the other. It erases nobody.
   * A deletion's user is found by the erasure as well when their account row is gone, so it is done only without them.
   */
  const userOf = async (did: Did, { kind, userId }: { kind: ErasureKind; userId: string | null }) => {
    const [user] = await db
      .select({ id: schema.user.id, abandoned: sql<boolean>`${stillAbandoned()}` })
      .from(schema.user)
      .innerJoin(schema.account, eq(schema.account.userId, schema.user.id))
      .where(and(eq(schema.account.providerId, PROVIDER_ID), eq(schema.account.accountId, did)));
    if (user === undefined) {
      if (kind !== "deletion" || userId === null) return null;
      const [left] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, userId));
      return left === undefined ? null : { id: left.id, back: false };
    }
    if (userId === null && kind === "deletion") return "unclear";
    if (userId !== null && user.id !== userId) return { id: user.id, back: true };
    if (kind === "deletion") return { id: user.id, back: false };
    return { id: user.id, back: !user.abandoned };
  };
  /**
   * Deletes the user an erasure is about. False for an abandoned sign-up that is none any more: this pass can have slept
   * past its turn, and they signed in or agreed since. Their rows are locked first, so either of those is seen here, or
   * waits and then finds no account. A member's own deletion lets nobody back into the same user.
   */
  const deleteUser = (id: string, kind: ErasureKind): Promise<boolean> =>
    db.transaction(async (tx) => {
      if (kind === "abandoned") {
        const still = await tx
          .select({ id: schema.user.id })
          .from(schema.user)
          .innerJoin(schema.account, eq(schema.account.userId, schema.user.id))
          .where(and(eq(schema.user.id, id), eq(schema.account.providerId, PROVIDER_ID), stillAbandoned()))
          .for("update");
        if (still.length === 0) return false;
      }
      await tx.delete(schema.user).where(eq(schema.user.id, id));
      return true;
    });
  return async (options: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    const at = now();
    let finished = 0;
    for (const did of await erased.due(at, RETRIES_PER_RUN)) {
      if (signal.aborted) break;
      await erased
        .retry(did, at, async ({ id, attempt, held, ...erasure }) => {
          const user = await userOf(did, erasure);
          if (user === null) return "done";
          if (user === "unclear") {
            log.warn("account.erasure_retry_failed", { reason: "account", attempt });
            return "failed";
          }
          if (user.back) return "returned";
          try {
            await eraseUser(user.id, AbortSignal.any([signal, held]), { id, did });
            held.throwIfAborted();
            if (!(await deleteUser(user.id, erasure.kind))) return "returned";
            finished += 1;
            return "done";
          } catch (error) {
            log.warn("account.erasure_retry_failed", {
              reason: error instanceof ErasureIncomplete ? error.step : "user",
              attempt,
            });
            return "failed";
          }
        })
        .catch(() => log.warn("account.erasure_retry_failed", { reason: "queue" }));
    }
    return finished;
  };
}

/** How old a user is before a missing account is no sign-up under way: a copy from before may write the two one by one. */
const ACCOUNTLESS_AFTER = "1 hour";

/**
 * Deletes the users without an atproto account, and through its foreign keys all that hangs on them. Nobody can sign in
 * to one, and its address keeps that member from signing up. None is made any more (better-auth.ts `transaction`); what
 * a copy from before left is found here. Such a user stores nothing under a DID: a sign-up stopped before its account
 * has done nothing yet, and a deletion erased the rest before it took the account. One whose erasure is on record is
 * left to its retry, which also says when that is done. Answers how many it deleted.
 */
export function createAccountlessSweep({
  database: { db },
  erased,
}: {
  readonly database: AuthDatabase;
  readonly erased: Pick<ErasedMembers, "queued">;
}) {
  return async (): Promise<number> => {
    const pending = (await erased.queued()).flatMap((did) => parseDid(did) ?? []).map(placeholderEmail);
    const account = db
      .select({ one: sql`1` })
      .from(schema.account)
      .where(and(eq(schema.account.userId, schema.user.id), eq(schema.account.providerId, PROVIDER_ID)));
    const gone = await db
      .delete(schema.user)
      .where(
        and(
          lt(schema.user.createdAt, sql`now() - ${ACCOUNTLESS_AFTER}::interval`),
          notExists(account),
          notInArray(schema.user.email, pending),
        ),
      )
      .returning({ id: schema.user.id });
    return gone.length;
  };
}

/** Abandoned sign-ups queued per run, oldest first. */
const SIGN_UPS_PER_RUN = 500;
/**
 * Users created from here on all met the terms step, so a missing agreement means one never given. Earlier users may
 * predate the step (migration 20261202230051 added the column with no backfill) and are never swept.
 */
const SWEPT_FROM = new Date("2026-12-15T00:00:00Z");

export type SignUpSweepOptions = {
  readonly database: AuthDatabase;
  readonly erased: Pick<ErasedMembers, "queued" | "queueAbandoned">;
  readonly sweptFrom?: Date;
  /** How many it queues at most in one run. */
  readonly perRun?: number;
};

/**
 * Queues abandoned sign-ups for erasure: users created since SWEPT_FROM who never agreed to the terms, over 30 days old,
 * with no sign-in in that time. The hourly erasure retry erases each and deletes its user, with its own
 * spacing between failed tries; signing in again or agreeing takes one off the queue. One on the queue already is left
 * out before the limit, so those whose erasure keeps failing never hold up newer ones. Answers how many it queued.
 */
export function createSignUpSweep({
  database,
  erased,
  sweptFrom = SWEPT_FROM,
  perRun = SIGN_UPS_PER_RUN,
}: SignUpSweepOptions) {
  const { db } = database;
  const since = sql`now() - ${ABANDONED_AFTER}::interval`;
  return async (): Promise<number> => {
    const abandoned = await db
      .select({ did: schema.account.accountId })
      .from(schema.user)
      .innerJoin(
        schema.account,
        and(eq(schema.account.userId, schema.user.id), eq(schema.account.providerId, PROVIDER_ID)),
      )
      .where(
        and(
          gte(schema.user.createdAt, sweptFrom),
          lt(schema.user.createdAt, since),
          stillAbandoned(),
          sql`${schema.account.accountId} <> ALL(${sql.param(await erased.queued())}::text[])`,
        ),
      )
      .orderBy(asc(schema.user.createdAt))
      .limit(perRun);
    let queued = 0;
    for (const row of abandoned) {
      const did = parseDid(row.did);
      if (did === null) continue;
      if (await erased.queueAbandoned(did)) queued += 1;
    }
    return queued;
  };
}
