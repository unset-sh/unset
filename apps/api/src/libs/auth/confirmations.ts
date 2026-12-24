// Confirming a sensitive action, whatever the method: the step-up every gated action reads (`confirmationState`),
// and the methods beside a passkey (modules/security/confirmation/contracts.ts). An authenticator app and backup codes are
// Better Auth's two-factor plugin, called through `auth.api.*` with the caller's own session; in that mode the plugin
// keeps no failure count and does not check that an app was proven, so both are checked here. Email codes are this
// file's own: the plugin's would go to the user's placeholder address, and it swallows a failed send.
// Each success keeps the verification row a passkey assertion keeps (`stepUpKey`), with the method that confirmed: most
// actions take any (`actionGate`), a change to the ways to confirm takes more than a mailed code from a member who has
// more (`factorGate`), and a few take only a passkey. Removing a method ends what it confirmed, in every session.
import { createHash, createHmac, hkdfSync, randomInt, timingSafeEqual } from "node:crypto";
import { APIError } from "better-auth/api";
import type { ConfirmedFor, StepUp } from "../../modules/security/passkey/contracts.ts";
import type { CodeRefusal, ConfirmationsPort, Gate, SendMail } from "../../modules/security/confirmation/contracts.ts";
import type { CodeAttempts } from "./code-attempts.ts";
import {
  asCaller,
  CHAT_RESET_S,
  chatResetKey,
  codeDayKey,
  codeFailuresKey,
  codeMailKey,
  codeMailSessionKey,
  codeSessionDayKey,
  confirmedBy,
  type ConfirmedWith,
  emailCodeKey,
  FIRST_PASSKEY_SIGN_IN_S,
  keepVerification,
  readSession,
  STEP_UP_S,
  stepUpKey,
  usedTotpKey,
  type Auth,
} from "./better-auth.ts";
import type { FactorChange, TellOfChange } from "./factor-notices.ts";

/** Ten wrong codes in a row in one session, of any method, lock codes there for fifteen minutes. */
const LOCK_AFTER = 10;
const LOCK_S = 15 * 60;
/**
 * The lockout lifts by itself, so a stolen session would keep guessing: thirty wrong codes a day, then only a passkey.
 * They are the session's own, so it cannot use up what the member's other browsers have; all of a member's sessions
 * together get a hundred.
 */
const WRONG_CODES_A_DAY = 30;
const MEMBER_WRONG_CODES_A_DAY = 100;
/** An email code counts for ten minutes and five tries, and the next one can be sent a minute after it. */
const EMAIL_CODE_S = 10 * 60;
const EMAIL_RESEND_S = 60;
const EMAIL_CODE_TRIES = 5;
/** One address gets at most five codes a day for each feature that sends them, whichever accounts ask; one that may have gone out counts. */
const EMAIL_CODES_A_DAY = 5;
/** Codes to confirm with go only to the member's own address: five a day for each session, and fifteen for the address. */
const CONFIRM_CODES_A_DAY = 15;
const DAY_S = 24 * 60 * 60;
const MAIL_DEADLINE_MS = 10_000;
/** The plugin accepts a code one 30 s step either side of now, so a code lives 90 s and at most three live at once. */
const TOTP_LIVE_S = 90;

type Context = Awaited<Auth["$context"]>;
type TwoFactorRow = { readonly id: string; readonly verified: boolean | null };
type EmailCode = {
  readonly hash: string;
  readonly tries: number;
  readonly purpose: "setup" | "confirm";
  readonly email: string;
  /** Sent while the member had no way to confirm, so it may only become their first. */
  readonly first?: boolean;
  /** Asked for with more than a mailed code. Any other expires once the member has a passkey or an authenticator app. */
  readonly strong?: boolean;
};

/**
 * Runs `work` alone for the member: no other change to their ways to confirm, and no confirmation with a code, runs at
 * once, in any replica, so two first methods cannot both pass the gate for a member who has none and a method being
 * removed confirms nothing more (libs/postgres/lock.ts). No mail is sent inside it.
 */
export type MethodChanges = <T>(userId: string, work: () => Promise<T>) => Promise<T>;

/** How a change to the ways to confirm is made: alone for the member, and told to them once it is (factor-notices.ts). */
export type FactorChanges = { readonly alone: MethodChanges; readonly tell: TellOfChange };

type Found = NonNullable<Awaited<ReturnType<typeof readSession>>>;

const twoFactorOf = async (context: Context, userId: string) =>
  context.adapter.findOne<TwoFactorRow>({ model: "twoFactor", where: [{ field: "userId", value: userId }] });

const verifiedEmailOf = (found: Found): string | null => {
  const user = found.user as { securityEmail?: string | null; securityEmailVerifiedAt?: Date | null };
  return user.securityEmailVerifiedAt ? (user.securityEmail ?? null) : null;
};

/** Whether the member has any way to confirm: a passkey, a proven authenticator app, or a proven address. */
async function hasMethod(context: Context, found: Found): Promise<boolean> {
  const user = found.user as { securityEmailVerifiedAt?: Date | null };
  return user.securityEmailVerifiedAt ? true : hasStrong(context, found);
}

/** Whether they have one that a mailbox alone does not open: a passkey, or a proven app and its backup codes. */
async function hasStrong(context: Context, found: Found): Promise<boolean> {
  if ((await twoFactorOf(context, found.user.id))?.verified === true) return true;
  return hasPasskey(context, found);
}

const hasPasskey = async (context: Context, found: Found): Promise<boolean> =>
  (await context.adapter.count({ model: "passkey", where: [{ field: "userId", value: found.user.id }] })) > 0;

/** Which confirmations count: `strong` is any but a mailed code. */
const ACCEPTED = {
  any: ["passkey", "authenticator", "backup", "email"],
  strong: ["passkey", "authenticator", "backup"],
  passkey: ["passkey"],
} as const satisfies Record<string, readonly ConfirmedWith[]>;
export type Accepted = keyof typeof ACCEPTED;
const HAS = { any: hasMethod, strong: hasStrong, passkey: hasPasskey } satisfies Record<Accepted, unknown>;

/**
 * Whether `kept` is this member's unexpired confirmation, by a method `accepted` names. For a `purpose` only one made
 * for just that counts.
 */
function freshFor(
  kept: { readonly value: string; readonly expiresAt: Date | string } | null,
  found: Found,
  accepted: Accepted = "any",
  purpose?: ConfirmedFor,
): boolean {
  const by = ACCEPTED[accepted].flatMap((method) => {
    const made = confirmedBy(found.user.id, method, "account_deletion");
    return purpose === undefined ? [confirmedBy(found.user.id, method), made] : [made];
  });
  return kept !== null && by.includes(kept.value) && new Date(kept.expiresAt).getTime() > Date.now();
}

/**
 * The step-up state of the caller's session, the one check every gated action makes. `passkey_missing` (its name
 * predates the other methods): the member has no way to confirm at all. `passkey_required`: they have one and
 * confirmed none in the last five minutes. Only what `accepted` names counts, both as the way to have and as the
 * confirmation; the latest confirmation decides, so a code after a passkey asks for the passkey again.
 */
export async function confirmationState(
  auth: Auth,
  headers: Headers,
  accepted: Accepted = "any",
  purpose?: ConfirmedFor,
): Promise<{ state: StepUp; found: Found | null }> {
  const found = await readSession(auth, headers);
  if (found === null) return { state: "no_session", found };
  const context = await auth.$context;
  if (!(await HAS[accepted](context, found))) return { state: "passkey_missing", found };
  const kept = await context.internalAdapter.findVerificationValue(stepUpKey(found.session.id));
  return { state: freshFor(kept, found, accepted, purpose) ? "fresh" : "passkey_required", found };
}

const signedInLately = (found: Found) =>
  Date.now() - new Date(found.session.createdAt).getTime() < FIRST_PASSKEY_SIGN_IN_S * 1000;

/**
 * Whether the caller may do what asks for a confirmation of any kind: a fresh one, or, with none to confirm with yet, a
 * session signed in within ten minutes. Null when they may. With a `purpose`, the confirmation was made for it.
 */
export async function actionGate(
  auth: Auth,
  headers: Headers,
  purpose?: ConfirmedFor,
): Promise<"no_session" | "sign_in_again" | "passkey_required" | null> {
  const { state, found } = await confirmationState(auth, headers, "any", purpose);
  if (state === "passkey_missing") return found !== null && signedInLately(found) ? null : "sign_in_again";
  return state === "fresh" ? null : state;
}

/** What let a change through: `none`, a sign-in within ten minutes with no way to confirm yet; `email`, a mailed code. */
type By = "none" | "email" | "strong";

/**
 * Whether the caller may add, remove or replace a way to confirm. As `actionGate`, but a member who has a passkey or an
 * authenticator app must have confirmed with one, or with a backup code: whoever reads their mail must not be able to
 * give themselves the rest (docs/decisions/0004). One who has only the address goes on with a mailed code.
 */
export async function factorGate(auth: Auth, headers: Headers): Promise<Gate | null> {
  const result = await factorGateOf(auth, headers);
  return typeof result === "string" ? result : null;
}

async function factorGateOf(auth: Auth, headers: Headers): Promise<Gate | { found: Found; by: By }> {
  const { state, found } = await confirmationState(auth, headers, "strong");
  if (found === null) return "no_session";
  if (state === "fresh") return { found, by: "strong" };
  if (state !== "passkey_missing") return "strong_confirmation_required";
  const gate = await actionGate(auth, headers);
  return gate ?? { found, by: (await hasMethod(await auth.$context, found)) ? "email" : "none" };
}

/** Says, inside a change, that it was made and what it was; the member hears of it once the change is over. */
type Made = (change: FactorChange) => void;

/**
 * Runs `work` alone for the caller, then tells them of the change it made, if any, at the address they had before. The
 * session is read again inside: a method may have been added, removed or replaced while this waited.
 */
async function aloneFor<T>(
  auth: Auth,
  { alone, tell }: FactorChanges,
  headers: Headers,
  work: (found: Found, made: Made) => Promise<T>,
): Promise<T | "no_session"> {
  const asked = await readSession(auth, headers);
  if (asked === null) return "no_session";
  const told: Parameters<TellOfChange>[0][] = [];
  try {
    return await alone(asked.user.id, async () => {
      const found = await readSession(auth, headers);
      if (found === null) return "no_session" as const;
      return work(found, (change) => {
        told.push({ userId: found.user.id, sessionId: found.session.id, change, email: verifiedEmailOf(found) });
      });
    });
  } finally {
    // Also when a later step failed: the change itself was made.
    for (const changed of told) await tell(changed);
  }
}

/** `factorGate` alone for the member, then `change` when it lets them through. */
export function gatedChange<T>(
  auth: Auth,
  changes: FactorChanges,
  headers: Headers,
  change: (found: Found, made: Made, by: By) => Promise<T>,
): Promise<T | Gate> {
  return aloneFor<T | Gate>(auth, changes, headers, async (_found, made) => {
    const gate = await factorGateOf(auth, headers);
    return typeof gate === "string" ? gate : change(gate.found, made, gate.by);
  });
}

/**
 * Ends what `methods` confirmed for the member, in every session: a method that is removed or replaced must not go on
 * opening things for the rest of its five minutes. Which passkey confirmed is not kept, so removing one ends them all.
 */
export async function endConfirmations(context: Context, userId: string, methods: readonly ConfirmedWith[]) {
  await context.adapter.deleteMany({
    model: "verification",
    where: [
      { field: "identifier", operator: "starts_with", value: stepUpKey("") },
      {
        field: "value",
        operator: "in",
        value: methods.flatMap((method) => [
          confirmedBy(userId, method),
          confirmedBy(userId, method, "account_deletion"),
        ]),
      },
    ],
  });
}

export async function takeConfirmation(
  auth: Auth,
  headers: Headers,
  purpose?: ConfirmedFor,
): Promise<"no_session" | "passkey_required" | null> {
  const found = await readSession(auth, headers);
  if (found === null) return "no_session";
  const context = await auth.$context;
  if (!(await hasMethod(context, found))) return null;
  const kept = await context.internalAdapter.consumeVerificationValue(stepUpKey(found.session.id));
  return freshFor(kept, found, "any", purpose) ? null : "passkey_required";
}

/**
 * Keeps a confirmation against the session, by `method`, and, with `chatReset`, for that one chat hop's reset. One made
 * for a `purpose` counts for everything any other does.
 */
export async function keepConfirmation(
  context: Context,
  found: Found,
  method: ConfirmedWith,
  { chatReset, purpose }: { readonly chatReset?: string | undefined; readonly purpose?: ConfirmedFor | undefined } = {},
): Promise<void> {
  await keepVerification(context.internalAdapter, {
    identifier: stepUpKey(found.session.id),
    value: confirmedBy(found.user.id, method, purpose),
    expiresAt: new Date(Date.now() + STEP_UP_S * 1000),
  });
  if (chatReset !== undefined) {
    await keepVerification(context.internalAdapter, {
      identifier: chatResetKey(found.session.id),
      value: chatReset,
      expiresAt: new Date(Date.now() + CHAT_RESET_S * 1000),
    });
  }
}

/** Better Auth's refusal by its code, or null for anything else, which is thrown on. */
const refusal = (error: unknown): string | null => {
  if (!(error instanceof APIError)) return null;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : String(error.status);
};

const sha256 = (text: string) => createHash("sha256").update(text).digest();

/**
 * An email code as stored: an HMAC under a key derived from Better Auth's current secret, since a six-digit code's bare
 * hash is reversed by trying all million, over the session and purpose it was sent for, so a stored value proves
 * nothing anywhere else. A secret rotation leaves the codes sent before it unprovable.
 */
function codeHasher(secret: string) {
  const key = Buffer.from(hkdfSync("sha256", secret, "", "unset:email-code:v1", 32));
  type For = { readonly sessionId: string; readonly purpose: EmailCode["purpose"] };
  const hash = (to: For, code: string) =>
    createHmac("sha256", key).update(`${to.sessionId}\0${to.purpose}\0${code}`).digest();
  return {
    hash: (to: For, code: string) => hash(to, code).toString("hex"),
    same: (hex: string, to: For, code: string) => {
      const stored = Buffer.from(hex, "hex");
      const given = hash(to, code);
      return stored.length === given.length && timingSafeEqual(stored, given);
    },
  };
}

/** The authenticator's URI with the member's own label, never the placeholder address the plugin puts there. */
export const labelled = (uri: string, label: string): string =>
  uri.replace(/^otpauth:\/\/totp\/[^?]*/, `otpauth://totp/unset:${encodeURIComponent(label)}`);

export function createConfirmations(
  auth: Auth,
  sendMail: SendMail | undefined,
  attempts: CodeAttempts,
  changes: FactorChanges,
): ConfirmationsPort {
  const context = auth.$context;
  let hasher: Promise<ReturnType<typeof codeHasher>> | undefined;
  const codes = () => (hasher ??= context.then((ctx) => codeHasher(ctx.secret)));

  /**
   * The two-factor plugin swaps the caller's session for a new one when `twoFactorEnabled` is false. Web holds that
   * session's token and the step-up is kept under its id, so the flag is set true before any plugin call. It gates
   * nothing here: the plugin's sign-in hook only watches sign-in paths this app does not have.
   */
  async function noSessionSwap(found: Found): Promise<void> {
    if ((found.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled === true) return;
    await (await context).internalAdapter.updateUser(found.user.id, { twoFactorEnabled: true });
  }

  type Caps = readonly (readonly [key: string, limit: number])[];
  /** Counts one use of each key for the day and answers true, or counts none and answers false when one is used up. */
  async function spendAll(caps: Caps): Promise<boolean> {
    for (const [at, [key, limit]] of caps.entries()) {
      if (await attempts.spend(key, limit, DAY_S)) continue;
      await refundAll(caps.slice(0, at));
      return false;
    }
    return true;
  }
  async function refundAll(caps: Caps): Promise<void> {
    for (const [key] of caps) await attempts.refund(key);
  }

  /** Runs one code check under the lockout and the day's caps: every check counts until it proves right, which clears the count. */
  async function counted({ session, user }: Found, check: () => Promise<boolean | CodeRefusal>) {
    const failures = codeFailuresKey(session.id);
    const day: Caps = [
      [codeSessionDayKey(session.id), WRONG_CODES_A_DAY],
      [codeDayKey(user.id), MEMBER_WRONG_CODES_A_DAY],
    ];
    if (!(await spendAll(day))) return "locked" as const;
    if (!(await attempts.reserve(failures, LOCK_AFTER, LOCK_S))) {
      await refundAll(day);
      return "locked" as const;
    }
    let result: boolean | CodeRefusal | undefined;
    try {
      result = await check();
    } finally {
      const wrong = result === false || result === "code_refused";
      if (result === true) await attempts.clear(failures);
      else if (!wrong) await attempts.release(failures);
      if (!wrong) await refundAll(day);
    }
    return result === true ? ("ok" as const) : result === false ? ("code_refused" as const) : result;
  }

  async function mail(to: string, code: string): Promise<"sent" | "failed" | "unanswered" | "mail_unavailable"> {
    if (sendMail === undefined) return "mail_unavailable";
    return sendMail(
      {
        to,
        subject: `Your unset security code: ${code}`,
        text:
          `Your unset security code is ${code}.\n\nIt works for ten minutes. If you didn't ask for it, you can ` +
          "ignore this email: nobody can use it without also being signed in to your account.\n",
      },
      AbortSignal.timeout(MAIL_DEADLINE_MS),
    );
  }

  /**
   * Sends a new code for `purpose`, replacing any code this session had, unless that one went out under a minute ago
   * or the address, or for `confirm` this session, already had its codes today. `by`: what let a new address be asked for.
   */
  async function sendEmailCode(found: Found, email: string, purpose: EmailCode["purpose"], by?: By) {
    const sends: Caps =
      purpose === "setup"
        ? [[codeMailKey(purpose, email), EMAIL_CODES_A_DAY]]
        : [
            [codeMailSessionKey(found.session.id), EMAIL_CODES_A_DAY],
            [codeMailKey(purpose, email), CONFIRM_CODES_A_DAY],
          ];
    if (!(await spendAll(sends))) return "daily_limit" as const;
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const value: EmailCode = {
      hash: (await codes()).hash({ sessionId: found.session.id, purpose }, code),
      tries: 0,
      purpose,
      email,
      ...(by === "none" ? { first: true } : {}),
      ...(by === "strong" ? { strong: true } : {}),
    };
    const key = emailCodeKey(found.session.id);
    if (!(await attempts.replace(key, JSON.stringify(value), EMAIL_CODE_S, EMAIL_RESEND_S))) {
      await refundAll(sends);
      return "too_soon" as const;
    }
    const result = await mail(email, code);
    // The day's slot goes back when nothing went out; the stored code and its minute's wait stay, so a failing mailer is
    // not retried in a loop, and a code that arrived after all still works.
    if (result === "failed" || result === "mail_unavailable") await refundAll(sends);
    return result === "failed" || result === "unanswered" ? ("mail_failed" as const) : result;
  }

  /** Checks this session's email code for `purpose`; a wrong one is kept with one more try, up to five. */
  async function checkEmailCode(found: Found, code: string, purpose: EmailCode["purpose"]) {
    const { same } = await codes();
    return attempts.judge<"code_expired" | "code_refused" | EmailCode>(emailCodeKey(found.session.id), (kept) => {
      if (kept === undefined) return { result: "code_expired" };
      const value = JSON.parse(kept) as EmailCode;
      if (value.purpose !== purpose || value.tries >= EMAIL_CODE_TRIES) return { result: "code_expired" };
      if (same(value.hash, { sessionId: found.session.id, purpose }, code)) return { result: value };
      return { result: "code_refused", keep: JSON.stringify({ ...value, tries: value.tries + 1 }) };
    });
  }

  /**
   * Runs `verify` for an authenticator code and answers false when the member already confirmed with that code while it
   * could still be live. The plugin keeps no used codes in session mode, so one tombstone row per code is written
   * first-writer-wins (`reserveVerificationValue`): two requests with one code cannot both pass.
   */
  async function usedOnce(ctx: Context, userId: string, code: string, verify: () => Promise<unknown>) {
    await verify();
    const identifier = `${usedTotpKey(userId)}:${sha256(code).toString("hex")}`;
    // An expired tombstone still holds its row, which would refuse this code forever.
    await ctx.adapter.deleteMany({
      model: "verification",
      where: [
        { field: "identifier", value: identifier },
        { field: "expiresAt", operator: "lt", value: new Date() },
      ],
    });
    return ctx.internalAdapter.reserveVerificationValue({
      identifier,
      value: "used",
      expiresAt: new Date(Date.now() + TOTP_LIVE_S * 1000),
    });
  }

  const gated = <T>(headers: Headers, change: (found: Found, made: Made, by: By) => Promise<T>) =>
    gatedChange(auth, changes, headers, change);

  return {
    async methods(headers) {
      const found = await readSession(auth, headers);
      if (found === null) return { ok: false, reason: "no_session" };
      const ctx = await context;
      const row = await twoFactorOf(ctx, found.user.id);
      const authenticator = row?.verified === true;
      const codes = authenticator
        ? ((await auth.api.viewBackupCodes({ body: { userId: found.user.id } })) as { backupCodes: string[] })
            .backupCodes.length
        : 0;
      const passkeys = await ctx.adapter.count({
        model: "passkey",
        where: [{ field: "userId", value: found.user.id }],
      });
      return { ok: true, methods: { passkeys, authenticator, backupCodes: codes, email: verifiedEmailOf(found) } };
    },

    async startAuthenticator(headers, label) {
      const result = await gated(headers, async (found) => {
        if ((await twoFactorOf(await context, found.user.id))?.verified === true) return "already_set" as const;
        // An app started and never proven is started again: the plugin replaces its secret and codes.
        await noSessionSwap(found);
        const started = await asCaller(auth, headers, () =>
          auth.api.enableTwoFactor({ headers, body: { method: "totp" } }),
        );
        if (started.method !== "totp" || started.totpURI === undefined || started.backupCodes === undefined)
          throw new Error("confirmations: the plugin enabled no authenticator");
        return { uri: labelled(started.totpURI, label), backupCodes: started.backupCodes };
      });
      return typeof result === "string" ? { ok: false, reason: result } : { ok: true, ...result };
    },

    async finishAuthenticator(headers, code) {
      return gated(headers, async (found, made) => {
        const row = await twoFactorOf(await context, found.user.id);
        if (row === null) return "not_started" as const;
        if (row.verified === true) return "ok" as const;
        await noSessionSwap(found);
        const result = await counted(found, async () => {
          try {
            return await usedOnce(await context, found.user.id, code, () =>
              asCaller(auth, headers, () => auth.api.verifyTOTP({ headers, body: { code } })),
            );
          } catch (error) {
            if (refusal(error) === "INVALID_CODE") return false;
            throw error;
          }
        });
        if (result === "ok") made("authenticator_added");
        return result;
      });
    },

    async removeAuthenticator(headers) {
      return gated(headers, async (found, made) => {
        const ctx = await context;
        // One that was started and never proven was no way to confirm.
        const proven = (await twoFactorOf(ctx, found.user.id))?.verified === true;
        // Not the plugin's `disableTwoFactor`, which swaps the session.
        const removed = await ctx.adapter.deleteMany({
          model: "twoFactor",
          where: [{ field: "userId", value: found.user.id }],
        });
        if (removed === 0) return "not_found" as const;
        if (proven) {
          made("authenticator_removed");
          await endConfirmations(ctx, found.user.id, ["authenticator", "backup"]);
        }
        return "ok" as const;
      });
    },

    async newBackupCodes(headers) {
      const result = await gated(headers, async (found) => {
        if ((await twoFactorOf(await context, found.user.id))?.verified !== true) return "not_found" as const;
        const { backupCodes } = await asCaller(auth, headers, () =>
          auth.api.generateBackupCodes({ headers, body: {} }),
        );
        await endConfirmations(await context, found.user.id, ["backup"]);
        return backupCodes;
      });
      return Array.isArray(result) ? { ok: true, backupCodes: result } : { ok: false, reason: result };
    },

    // Only the gate is checked alone: the code adds no method until verifyEmail, which checks again.
    async startEmail(headers, email) {
      const allowed = await gated(headers, (found, _made, by) => Promise.resolve({ found, by }));
      return typeof allowed === "string" ? allowed : sendEmailCode(allowed.found, email, "setup", allowed.by);
    },

    // Proving the address confirms nothing: the change that started it was already gated. A code sent as the member's
    // first way to confirm expires once they have another, and one asked for with a mailed code once they have more.
    async verifyEmail(headers, code) {
      return aloneFor(auth, changes, headers, async (found, made) => {
        let proven: EmailCode | null = null;
        const result = await counted(found, async () => {
          const checked = await checkEmailCode(found, code, "setup");
          if (typeof checked === "string") return checked;
          proven = checked;
          return true;
        });
        if (result !== "ok" || proven === null) return result === "ok" ? "code_expired" : result;
        const { email, first, strong } = proven as EmailCode;
        const ctx = await context;
        if (first === true ? await hasMethod(ctx, found) : strong !== true && (await hasStrong(ctx, found)))
          return "code_expired";
        await ctx.internalAdapter.updateUser(found.user.id, {
          securityEmail: email,
          securityEmailVerifiedAt: new Date(),
        });
        const before = verifiedEmailOf(found);
        if (before !== email) made(before === null ? "email_added" : "email_changed");
        if (before !== null && before !== email) await endConfirmations(ctx, found.user.id, ["email"]);
        return "ok";
      });
    },

    async removeEmail(headers) {
      return gated(headers, async (found, made) => {
        if (verifiedEmailOf(found) === null) return "not_found" as const;
        const ctx = await context;
        await ctx.internalAdapter.updateUser(found.user.id, { securityEmail: null, securityEmailVerifiedAt: null });
        made("email_removed");
        await endConfirmations(ctx, found.user.id, ["email"]);
        return "ok" as const;
      });
    },

    async sendCode(headers) {
      const found = await readSession(auth, headers);
      if (found === null) return "no_session";
      const email = verifiedEmailOf(found);
      if (email === null) return "method_missing";
      return sendEmailCode(found, email, "confirm");
    },

    async confirm(headers, { method, code, chatReset, purpose }) {
      return aloneFor(auth, changes, headers, async (found) => {
        const ctx = await context;
        if (method === "email") {
          if (verifiedEmailOf(found) === null) return "method_missing";
        } else if ((await twoFactorOf(ctx, found.user.id))?.verified !== true) return "method_missing";
        else await noSessionSwap(found);
        const result = await counted(found, async () => {
          if (method === "email") {
            const checked = await checkEmailCode(found, code, "confirm");
            if (typeof checked === "string") return checked;
            // The address may have been replaced since, and whoever reads the old one confirms nothing.
            return checked.email === verifiedEmailOf(found) ? true : "code_expired";
          }
          try {
            if (method === "authenticator")
              return await usedOnce(ctx, found.user.id, code, () =>
                asCaller(auth, headers, () => auth.api.verifyTOTP({ headers, body: { code } })),
              );
            await asCaller(auth, headers, () =>
              auth.api.verifyBackupCode({ headers, body: { code, disableSession: true } }),
            );
            return true;
          } catch (error) {
            const code = refusal(error);
            // CONFLICT: another confirmation used up the same backup code at the same moment.
            if (code === "INVALID_CODE" || code === "INVALID_BACKUP_CODE" || code === "CONFLICT") return false;
            throw error;
          }
        });
        if (result !== "ok") return result;
        await keepConfirmation(ctx, found, method, { chatReset, purpose });
        return "ok";
      });
    },
  };
}
