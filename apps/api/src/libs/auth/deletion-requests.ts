// Deleting the account without a confirmation, for a member who has a way to confirm and cannot use it: a request kept
// as one Better Auth verification row per member (`deletionRequestKey`), holding when it was made and lapsing with the
// row. The request alone deletes nothing: DELETE /me/account accepts it once DELETE_WAIT_S has passed, from a session
// signed in within ten minutes, and the start of the erasure uses it up in its own transaction, so a deletion that never
// began can be tried again and one that has can no longer be cancelled. Every session but the asking one gets a notice,
// sessions signed in later too, and any may cancel it.
// The same row says that a deletion, confirmed or asked for, began on the member's own server (`commit`) and is not
// over. That stays until the account goes. It permits nothing by itself: who goes on confirms, or waits
// for a new request. One that began by request also goes on after a sign-in alone, for `SIGN_IN_FINISHES_S` and while
// the ways to confirm are those of when it began.
import { createHash } from "node:crypto";
import {
  type BegunDeletion,
  DELETE_WAIT_S,
  DELETE_WINDOW_S,
  type DeletionRequest,
  type DeletionRequestsPort,
  SIGN_IN_FINISHES_S,
} from "../../modules/account/contracts.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { SendMail } from "../../modules/security/confirmation/contracts.ts";
import { type Auth, deletionRequestKey, FIRST_PASSKEY_SIGN_IN_S, readSession } from "./better-auth.ts";
import { actionGate, type MethodChanges } from "./confirmations.ts";

const MAIL_DEADLINE_MS = 10_000;

type Warning = "requested" | "deleted" | "begun";

export type DeletionRequestOptions = {
  /** Tells the member's sessions, all but `sessionId`, that a deletion was asked for (shared/notifications.ts). */
  readonly announce: (userId: string, sessionId: string) => Promise<void>;
  readonly sendMail: SendMail | undefined;
  /** Hears that a warning was refused or never answered, by which one it was. */
  readonly mailFailed: (warning: Warning, result: "failed" | "unanswered") => void;
  /** Has `warnAgain` asked for `warning`, that of a request that was made: it may not have gone out. */
  readonly warningOwed: (warning: string) => void;
  /**
   * Runs `work` while no other deletion or cancel for `userId` runs (a per-member advisory lock); its `lost` aborts when
   * that no longer holds.
   */
  readonly alone: <T>(userId: string, work: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  /**
   * Runs `work` while none of `userId`'s ways to confirm changes (`FactorChanges.alone`): for a few statements only,
   * never while the member's own server is asked. Where it comes among the locks: libs/postgres/lock.ts.
   */
  readonly aloneWithWays: MethodChanges;
  /** Whether `did`'s account is erased or being erased (erased-members.ts). */
  readonly leaving: (did: Did) => Promise<boolean>;
  readonly now?: () => Date;
};

type Row = { readonly value: string; readonly expiresAt: Date | string };

/** The row's value: when it was asked, and an id of its own. One from before requests had ids is known by its time. */
const valueOf = (at: Date) => `${at.toISOString()} ${crypto.randomUUID()}`;

/** That a deletion has begun does not lapse: what is gone stays gone, so it waits for the try that finishes it. */
export const NEVER = new Date("9999-12-31T00:00:00Z");

/**
 * A row after `commit`: the request's time, or that of the last try a sign-in let go on (`goOn`), its id, `begun`, when, and how it is now. That is the ways to confirm the
 * member had (`waysOf`) when it began with the request, `confirmed` when it takes a confirmation to go on, and `asked`
 * when the time and id are of a new request, made since because they cannot confirm.
 */
const begunValue = (request: string, at: Date, how: string) => `${request} begun ${at.toISOString()} ${how}`;
const CONFIRMED = "confirmed";
const ASKED = "asked";

/** A row as it is kept. `request`: one that waits; `begun`: with the ways to confirm that a sign-in may stand in for. */
type Kept = {
  readonly id: string;
  readonly request: DeletionRequest | null;
  readonly begun: { readonly at: Date; readonly ways: string | null } | null;
};

// The parts go by their place. Whatever needs one more gives them names first, as JSON.
const keptOf = (row: Row): Kept => {
  const [at = "", id = at, state, begunAt = at, how = CONFIRMED] = row.value.split(" ");
  const requestedAt = new Date(at);
  const usableUntil = new Date(requestedAt.getTime() + (DELETE_WAIT_S + DELETE_WINDOW_S) * 1000);
  const request = {
    id,
    requestedAt,
    deletableFrom: new Date(requestedAt.getTime() + DELETE_WAIT_S * 1000),
    expiresAt: state === undefined ? new Date(row.expiresAt) : usableUntil,
  };
  if (state === undefined) return { id, request, begun: null };
  const begun = { at: new Date(begunAt), ways: how === CONFIRMED || how === ASKED ? null : how };
  return { id, request: how === ASKED ? request : null, begun };
};

const when = (at: Date) => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;

export function createDeletionRequests(
  auth: Auth,
  {
    announce,
    sendMail,
    mailFailed,
    warningOwed,
    alone,
    aloneWithWays,
    leaving,
    now = () => new Date(),
  }: DeletionRequestOptions,
): DeletionRequestsPort & {
  /**
   * Sends `warning` once more while its request waits, and none for a later one; `failed` when nothing was sent, so it can
   * be tried again. One nobody knows about is not, or a slow mail server would send it each time.
   */
  readonly warnAgain: (warning: string, signal: AbortSignal) => Promise<"done" | "failed">;
} {
  const sessionOf = (headers: Headers) => readSession(auth, headers);
  type Found = NonNullable<Awaited<ReturnType<typeof sessionOf>>>;

  const signedInLately = (found: Found) =>
    now().getTime() - new Date(found.session.createdAt).getTime() < FIRST_PASSKEY_SIGN_IN_S * 1000;

  const emailOf = (found: { readonly user: object }): string | null => {
    const user = found.user as { securityEmail?: string | null; securityEmailVerifiedAt?: Date | null };
    return user.securityEmailVerifiedAt ? (user.securityEmail ?? null) : null;
  };

  async function pending(userId: string): Promise<Row | null> {
    const row = await (await auth.$context).internalAdapter.findVerificationValue(deletionRequestKey(userId));
    return row !== null && new Date(row.expiresAt).getTime() > now().getTime() ? row : null;
  }

  /** What `row` holds now: a request that lapsed beside a deletion that has begun is no request any more. */
  const read = (row: Row | null): Kept | null => {
    if (row === null) return null;
    const kept = keptOf(row);
    const lapsed = kept.request !== null && kept.request.expiresAt.getTime() <= now().getTime();
    return lapsed ? { ...kept, request: null } : kept;
  };

  const exactly = (userId: string, row: Row) => [
    { field: "identifier", value: deletionRequestKey(userId) },
    { field: "value", value: row.value },
  ];

  /** Puts `value` in place of exactly `row`, for good, in one statement; false when another, or none, is kept by now. */
  async function replace(userId: string, row: Row, value: string): Promise<boolean> {
    const { adapter } = await auth.$context;
    const update = { value, expiresAt: NEVER };
    return (await adapter.updateMany({ model: "verification", where: exactly(userId, row), update })) > 0;
  }

  /**
   * Takes back exactly the request `row` holds, in one statement; false when another, or none, is kept by now. That a
   * deletion has begun stays.
   */
  async function takeBack(userId: string, row: Row): Promise<boolean> {
    const { begun } = keptOf(row);
    if (begun !== null) return replace(userId, row, begunValue(valueOf(begun.at), begun.at, CONFIRMED));
    const { adapter } = await auth.$context;
    return (await adapter.deleteMany({ model: "verification", where: exactly(userId, row) })) > 0;
  }

  const hasBegun = async (userId: string) => (read(await pending(userId))?.begun ?? null) !== null;

  /** Keeps `row` for a member who has none; false when there is one. A lapsed one goes first, as it holds the name. */
  async function keep(userId: string, row: { readonly value: string; readonly expiresAt: Date }): Promise<boolean> {
    const context = await auth.$context;
    const identifier = deletionRequestKey(userId);
    const lapsed = { field: "expiresAt", operator: "lte" as const, value: now() };
    await context.adapter.deleteMany({
      model: "verification",
      where: [{ field: "identifier", value: identifier }, lapsed],
    });
    return context.internalAdapter.reserveVerificationValue({ identifier, ...row });
  }

  /**
   * The member's ways to confirm as one value, which is another once any is added, removed or replaced. Using up a backup
   * code changes it too: who has one can confirm.
   */
  async function waysOf(userId: string): Promise<string> {
    const { adapter, internalAdapter } = await auth.$context;
    const where = [{ field: "userId", value: userId }];
    const passkeys = await adapter.findMany<{ id: string }>({ model: "passkey", where });
    const app = await adapter.findOne<{ id: string; secret: string; backupCodes: string; verified: boolean | null }>({
      model: "twoFactor",
      where,
    });
    const user = (await internalAdapter.findUserById(userId)) as {
      securityEmail?: string | null;
      securityEmailVerifiedAt?: Date | string | null;
    } | null;
    const ways = [
      passkeys.map(({ id }) => id).toSorted(),
      app?.verified === true ? [app.id, app.secret, app.backupCodes] : [],
      user?.securityEmailVerifiedAt ? [user.securityEmail, new Date(user.securityEmailVerifiedAt).toISOString()] : [],
    ];
    return createHash("sha256").update(JSON.stringify(ways)).digest("hex");
  }

  /** Until when a sign-in alone lets the member go on with the deletion that has begun; null when it does not. */
  async function signInUntil(userId: string, begun: Kept["begun"]): Promise<Date | null> {
    if (begun === null || begun.ways === null) return null;
    const until = new Date(begun.at.getTime() + SIGN_IN_FINISHES_S * 1000);
    if (until.getTime() <= now().getTime()) return null;
    return begun.ways === (await waysOf(userId)) ? until : null;
  }

  /** `DeletionClaim.commit` with the request `row` holds: one statement on exactly that, so a cancel or this comes first. */
  async function commit(userId: string, row: Row): Promise<{ readonly request: string } | null> {
    // One that goes on has used its request already.
    if (keptOf(row).request === null) return { request: row.value };
    const [at = "", id = at] = row.value.split(" ");
    return aloneWithWays(userId, async () => {
      const value = begunValue(`${at} ${id}`, now(), await waysOf(userId));
      return (await replace(userId, row, value)) ? { request: value } : null;
    });
  }

  /**
   * Lets a deletion that has begun go on after a sign-in alone. While no way to confirm can change, it decides whether
   * that is enough and writes down, as the row's time, that this try goes on: a change made after that comes too
   * late for this try, one before it is seen. The ways are read once more after that, as the lock may have been lost.
   * The row as it is then, or why not.
   */
  async function goOn(found: Found, row: Row, { id, begun }: Kept): Promise<Row | "none" | "sign_in_again"> {
    const userId = found.user.id;
    return aloneWithWays(userId, async () => {
      if (begun === null || begun.ways === null || (await signInUntil(userId, begun)) === null) return "none";
      if (!signedInLately(found)) return "sign_in_again";
      const value = begunValue(`${now().toISOString()} ${id}`, begun.at, begun.ways);
      if (!(await replace(userId, row, value)) || begun.ways !== (await waysOf(userId))) return "none";
      return { value, expiresAt: NEVER };
    });
  }

  /** The same for a deletion the member confirmed, which needs no request and uses up one that waits. */
  async function commitConfirmed(userId: string): Promise<{ readonly request: undefined }> {
    const done = { request: undefined };
    // A cancel or a new request can come in between, each of them once.
    for (let tries = 0; tries < 5; tries += 1) {
      const row = await pending(userId);
      if (row === null) {
        const at = now();
        if (await keep(userId, { value: begunValue(valueOf(at), at, CONFIRMED), expiresAt: NEVER })) return done;
        continue;
      }
      const { request, begun } = keptOf(row);
      if (request === null) return done;
      const value = begunValue(`${request.requestedAt.toISOString()} ${request.id}`, begun?.at ?? now(), CONFIRMED);
      if (await replace(userId, row, value)) return done;
    }
    throw new Error("deletion-request: its beginning could not be recorded");
  }

  /** Sends once. The notice in unset stands without it, so a mail that fails refuses nothing. */
  async function mail(warning: Warning, to: string, subject: string, text: string, signal?: AbortSignal) {
    if (sendMail === undefined) return "sent";
    const late = AbortSignal.timeout(MAIL_DEADLINE_MS);
    const result = await sendMail({ to, subject, text }, signal === undefined ? late : AbortSignal.any([late, signal]));
    if (result !== "sent") mailFailed(warning, result);
    return result;
  }

  const warn = (email: string, request: DeletionRequest, signal?: AbortSignal) =>
    mail(
      "requested",
      email,
      "Someone asked to delete your unset account",
      `Someone signed in to your unset account asked to delete it without confirming it's you.\n\n` +
        `It can be deleted from ${when(request.deletableFrom)} until ${when(request.expiresAt)}. ` +
        "If it wasn't you, sign in to unset, open Settings, then Account, and cancel the request.\n",
      signal,
    );

  return {
    async current(headers) {
      const found = await sessionOf(headers);
      if (found === null) return "no_session";
      const kept = read(await pending(found.user.id));
      const begun: BegunDeletion | null =
        kept === null || kept.begun === null
          ? null
          : { at: kept.begun.at, signInUntil: await signInUntil(found.user.id, kept.begun) };
      return { request: kept?.request ?? null, begun };
    },

    async request(headers) {
      const found = await sessionOf(headers);
      if (found === null) return { ok: false, reason: "no_session" };
      const gate = await actionGate(auth, headers);
      if (gate === "no_session") return { ok: false, reason: gate };
      if (gate !== "passkey_required") return { ok: false, reason: gate === null ? "not_needed" : gate };
      if (!signedInLately(found)) return { ok: false, reason: "sign_in_again" };
      const userId = found.user.id;
      const before = await pending(userId);
      const kept = read(before);
      if (kept !== null && kept.request !== null) return { ok: true, created: false, request: kept.request };
      const begun = kept?.begun ?? null;
      if ((await signInUntil(userId, begun)) !== null) return { ok: false, reason: "not_needed" };
      const at = now();
      const asked = valueOf(at);
      const row =
        begun === null
          ? { value: asked, expiresAt: new Date(at.getTime() + (DELETE_WAIT_S + DELETE_WINDOW_S) * 1000) }
          : { value: begunValue(asked, begun.at, ASKED), expiresAt: NEVER };
      const stored = before === null ? await keep(userId, row) : await replace(userId, before, row.value);
      if (!stored) {
        const raced = read(await pending(userId))?.request;
        if (!raced) throw new Error("deletion-request: neither kept nor found");
        return { ok: true, created: false, request: raced };
      }
      const { request } = keptOf(row);
      if (request === null) throw new Error("deletion-request: kept as none");
      try {
        await announce(userId, found.session.id);
      } catch (error) {
        await takeBack(userId, row);
        throw error;
      }
      const email = emailOf(found);
      if (email !== null && (await warn(email, request)) !== "sent") warningOwed(`${userId} ${request.id}`);
      return { ok: true, created: true, request };
    },

    async warnAgain(warning, signal) {
      const [userId = "", id = ""] = warning.split(" ");
      const request = id === "" ? undefined : read(await pending(userId))?.request;
      if (request?.id !== id) return "done";
      const user = await (await auth.$context).internalAdapter.findUserById(userId);
      const email = user === null ? null : emailOf({ user });
      return email !== null && (await warn(email, request, signal)) === "failed" ? "failed" : "done";
    },

    async cancel(headers, id) {
      const found = await sessionOf(headers);
      if (found === null) return "no_session";
      const userId = found.user.id;
      return alone(userId, async () => {
        const row = await pending(userId);
        if (row !== null && keptOf(row).id === id) {
          if (keptOf(row).request !== null && (await takeBack(userId, row))) return "ok";
          const left = await pending(userId);
          if (left !== null && keptOf(left).id === id) return "begun";
        }
        // The start of a deletion ends every session with the request it uses up.
        if ((await sessionOf(headers)) !== null) return "not_found";
        const did = parseDid(found.session.did ?? "");
        return did !== null && (await leaving(did)) ? "begun" : "no_session";
      });
    },

    async deleteWith(headers, work) {
      const first = await sessionOf(headers);
      if (first === null) return { ok: false, reason: "no_session" };
      return alone(first.user.id, async (lost) => {
        const found = await sessionOf(headers);
        if (found === null) return { ok: false, reason: "no_session" } as const;
        const userId = found.user.id;
        const row = await pending(userId);
        const kept = read(row);
        if (row === null || kept === null) return { ok: false, reason: "none" } as const;
        let used = row;
        if (kept.request === null) {
          const going = await goOn(found, row, kept);
          if (typeof going === "string") return { ok: false, reason: going } as const;
          used = going;
        } else if (now().getTime() < kept.request.deletableFrom.getTime()) {
          return { ok: false, reason: "waiting" } as const;
        } else if (!signedInLately(found)) return { ok: false, reason: "sign_in_again" } as const;
        const claim = {
          begun: kept.begun !== null,
          begunSince: () => hasBegun(userId),
          request: used.value,
          lost,
          commit: () => commit(userId, used),
        };
        return { ok: true, email: emailOf(found), result: await work(claim) } as const;
      });
    },

    async confirmed(headers) {
      const found = await sessionOf(headers);
      if (found === null) return "no_session";
      const userId = found.user.id;
      return {
        begun: await hasBegun(userId),
        begunSince: () => hasBegun(userId),
        commit: () => commitConfirmed(userId),
      };
    },

    async tellDeleted(email, finished) {
      if (finished) {
        await mail(
          "deleted",
          email,
          "Your unset account was deleted",
          "Your unset account was deleted, as asked from a browser signed in to it. Your account with your account " +
            "provider is not affected. Signing in to unset again starts a new, empty account.\n",
        );
        return;
      }
      await mail(
        "begun",
        email,
        "The deletion of your unset account has begun",
        "The deletion of your unset account has begun, as asked from a browser signed in to it, and can't be stopped any " +
          "more. Part of it could not be deleted yet. unset finishes that by itself, and you can't sign in to unset with " +
          "this account until it has. Your account with your account provider is not affected.\n",
      );
    },
  };
}
