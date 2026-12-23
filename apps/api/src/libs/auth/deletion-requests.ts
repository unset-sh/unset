// Deleting the account without a confirmation, for a member who has a way to confirm and cannot use it: a request kept
// as one Better Auth verification row per member (`deletionRequestKey`), holding when it was made and lapsing with the
// row. The request alone deletes nothing: DELETE /me/account accepts it once DELETE_WAIT_S has passed, from a session
// signed in within ten minutes, and the start of the erasure uses it up in its own transaction, so a deletion that never
// began can be tried again and one that has can no longer be cancelled. One that first clears the member's own server marks
// the row before that (`commit`), which has the same effect. Every session but the asking one gets a notice, sessions signed in later too, and any may cancel it.
import {
  DELETE_WAIT_S,
  DELETE_WINDOW_S,
  type DeletionRequest,
  type DeletionRequestsPort,
} from "../../modules/account/contracts.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { SendMail } from "../../modules/security/confirmation/contracts.ts";
import { type Auth, deletionRequestKey, FIRST_PASSKEY_SIGN_IN_S, readSession } from "./better-auth.ts";
import { changeGate } from "./confirmations.ts";

const MAIL_DEADLINE_MS = 10_000;

type Warning = "requested" | "deleted";

export type DeletionRequestOptions = {
  /** Tells the member's sessions, all but `sessionId`, that a deletion was asked for (shared/notifications.ts). */
  readonly announce: (userId: string, sessionId: string) => Promise<void>;
  readonly sendMail: SendMail | undefined;
  /** Hears that a warning was refused or never answered, by which one it was. */
  readonly mailFailed: (warning: Warning, result: "failed" | "unanswered") => void;
  /** Has `warnAgain` asked for `userId`, whose request was made and whose warning may not have gone out. */
  readonly warningOwed: (userId: string) => void;
  /**
   * Runs `work` while no other deletion or cancel for `userId` runs (a per-member advisory lock); its `lost` aborts when
   * that no longer holds.
   */
  readonly alone: <T>(userId: string, work: (lost: AbortSignal) => Promise<T>) => Promise<T>;
  /** Whether `did`'s account is erased or being erased (erased-members.ts). */
  readonly leaving: (did: Did) => Promise<boolean>;
  readonly now?: () => Date;
};

type Row = { readonly value: string; readonly expiresAt: Date | string };

/** The row's value: when it was asked, and an id of its own. One from before requests had ids is known by its time. */
const valueOf = (at: Date) => `${at.toISOString()} ${crypto.randomUUID()}`;

/** Ends the value of a request whose deletion has begun. */
const BEGUN = "begun";
/** A begun request does not lapse: what is gone stays gone, so it waits for the try that finishes it. */
export const NEVER = new Date("9999-12-31T00:00:00Z");

const requestOf = (row: Row): DeletionRequest => {
  const [at = "", id = at, state] = row.value.split(" ");
  const requestedAt = new Date(at);
  return {
    id,
    requestedAt,
    deletableFrom: new Date(requestedAt.getTime() + DELETE_WAIT_S * 1000),
    expiresAt: new Date(row.expiresAt),
    begun: state === BEGUN,
  };
};

const when = (at: Date) => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;

export function createDeletionRequests(
  auth: Auth,
  { announce, sendMail, mailFailed, warningOwed, alone, leaving, now = () => new Date() }: DeletionRequestOptions,
): DeletionRequestsPort & {
  /**
   * Sends the warning of the request `userId` still has waiting once more; `failed` when nothing was sent, so it can be
   * tried again. One nobody knows about is not, or a slow mail server would send it each time.
   */
  readonly warnAgain: (userId: string, signal: AbortSignal) => Promise<"done" | "failed">;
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

  /** Takes back exactly the request `row` holds, in one statement; false when another, or none, is kept by now. */
  async function takeBack(userId: string, row: Row): Promise<boolean> {
    const taken = await (
      await auth.$context
    ).adapter.deleteMany({
      model: "verification",
      where: [
        { field: "identifier", value: deletionRequestKey(userId) },
        { field: "value", value: row.value },
      ],
    });
    return taken > 0;
  }

  /** `DeletionClaim.commit`: one statement on exactly the request `row` holds, so a cancel or this comes first. */
  async function commit(userId: string, row: Row): Promise<string | null> {
    if (requestOf(row).begun) return row.value;
    const [at = "", id = at] = row.value.split(" ");
    const value = `${at} ${id} ${BEGUN}`;
    const changed = await (
      await auth.$context
    ).adapter.updateMany({
      model: "verification",
      where: [
        { field: "identifier", value: deletionRequestKey(userId) },
        { field: "value", value: row.value },
      ],
      update: { value, expiresAt: NEVER },
    });
    if (changed > 0) return value;
    const kept = await pending(userId);
    return kept?.value === value ? value : null;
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
      const row = await pending(found.user.id);
      return row === null ? null : requestOf(row);
    },

    async request(headers) {
      const found = await sessionOf(headers);
      if (found === null) return { ok: false, reason: "no_session" };
      const gate = await changeGate(auth, headers);
      if (gate === "no_session") return { ok: false, reason: gate };
      if (gate !== "passkey_required") return { ok: false, reason: gate === null ? "not_needed" : gate };
      if (!signedInLately(found)) return { ok: false, reason: "sign_in_again" };
      const context = await auth.$context;
      const identifier = deletionRequestKey(found.user.id);
      const kept = await pending(found.user.id);
      if (kept !== null) return { ok: true, created: false, request: requestOf(kept) };
      // A lapsed row still holds its identifier, which would refuse every request after it.
      await context.adapter.deleteMany({
        model: "verification",
        where: [
          { field: "identifier", value: identifier },
          { field: "expiresAt", operator: "lte", value: now() },
        ],
      });
      const at = now();
      const row = {
        value: valueOf(at),
        expiresAt: new Date(at.getTime() + (DELETE_WAIT_S + DELETE_WINDOW_S) * 1000),
      };
      if (!(await context.internalAdapter.reserveVerificationValue({ identifier, ...row }))) {
        const raced = await pending(found.user.id);
        if (raced === null) throw new Error("deletion-request: neither kept nor found");
        return { ok: true, created: false, request: requestOf(raced) };
      }
      const request = requestOf(row);
      try {
        await announce(found.user.id, found.session.id);
      } catch (error) {
        await takeBack(found.user.id, row);
        throw error;
      }
      const email = emailOf(found);
      if (email !== null && (await warn(email, request)) !== "sent") warningOwed(found.user.id);
      return { ok: true, created: true, request };
    },

    async warnAgain(userId, signal) {
      const row = await pending(userId);
      if (row === null || requestOf(row).begun) return "done";
      const user = await (await auth.$context).internalAdapter.findUserById(userId);
      const email = user === null ? null : emailOf({ user });
      return email !== null && (await warn(email, requestOf(row), signal)) === "failed" ? "failed" : "done";
    },

    async cancel(headers, id) {
      const found = await sessionOf(headers);
      if (found === null) return "no_session";
      const userId = found.user.id;
      return alone(userId, async () => {
        const row = await pending(userId);
        if (row !== null && requestOf(row).id === id) {
          if (!requestOf(row).begun && (await takeBack(userId, row))) return "ok";
          const kept = await pending(userId);
          if (kept !== null && requestOf(kept).id === id) return "begun";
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
        const row = await pending(found.user.id);
        if (row === null) return { ok: false, reason: "none" } as const;
        if (now().getTime() < requestOf(row).deletableFrom.getTime()) return { ok: false, reason: "waiting" } as const;
        if (!signedInLately(found)) return { ok: false, reason: "sign_in_again" } as const;
        return {
          ok: true,
          email: emailOf(found),
          result: await work({ request: row.value, lost, commit: () => commit(found.user.id, row) }),
        } as const;
      });
    },

    async tellDeleted(email) {
      await mail(
        "deleted",
        email,
        "Your unset account was deleted",
        "Your unset account was deleted, as asked from a browser signed in to it. Your account with your account provider is not " +
          "affected. Signing in to unset again starts a new, empty account.\n",
      );
    },
  };
}
