// Confirming a sensitive action, whatever the method: the step-up every gated action reads (`confirmationState`),
// and the methods beside a passkey (modules/security/confirmation/contracts.ts). An authenticator app and backup codes are
// Better Auth's two-factor plugin, called through `auth.api.*` with the caller's own session; in that mode the plugin
// keeps no failure count and does not check that an app was proven, so both are checked here. Email codes are this
// file's own: the plugin's would go to the user's placeholder address, and it swallows a failed send.
// Each success keeps the verification row a passkey assertion keeps (`stepUpKey`), so a caller cannot tell which
// method confirmed.
import { createHash, createHmac, hkdfSync, randomInt, timingSafeEqual } from "node:crypto";
import { APIError } from "better-auth/api";
import type { StepUp } from "../../modules/security/passkey/contracts.ts";
import type { CodeRefusal, ConfirmationsPort, Gate, SendMail } from "../../modules/security/confirmation/contracts.ts";
import type { CodeAttempts } from "./code-attempts.ts";
import {
  asCaller,
  CHAT_RESET_S,
  chatResetKey,
  codeDayKey,
  codeMailKey,
  confirmedBy,
  emailCodeKey,
  FIRST_PASSKEY_SIGN_IN_S,
  keepVerification,
  readSession,
  STEP_UP_S,
  stepUpKey,
  usedTotpKey,
  type Auth,
} from "./better-auth.ts";

/** Ten wrong codes in a row, of any method, lock codes for fifteen minutes. */
const LOCK_AFTER = 10;
const LOCK_S = 15 * 60;
/** The lockout lifts by itself, so a stolen session would keep guessing: thirty wrong codes a day, then only a passkey. */
const WRONG_CODES_A_DAY = 30;
/** An email code counts for ten minutes and five tries, and the next one can be sent a minute after it. */
const EMAIL_CODE_S = 10 * 60;
const EMAIL_RESEND_S = 60;
const EMAIL_CODE_TRIES = 5;
/** One address gets at most five codes a day for each feature that sends them, whichever accounts ask; one that may have gone out counts. */
const EMAIL_CODES_A_DAY = 5;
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
};

/**
 * Runs `work` alone for the member: no other change to their ways to confirm, and no confirmation with a code, runs at
 * once, in any replica, so two first methods cannot both pass the gate for a member who has none and a method being
 * removed confirms nothing more (libs/postgres/lock.ts). No mail is sent inside it.
 */
export type MethodChanges = <T>(userId: string, work: () => Promise<T>) => Promise<T>;

type Found = NonNullable<Awaited<ReturnType<typeof readSession>>>;

const twoFactorOf = async (context: Context, userId: string) =>
  context.adapter.findOne<TwoFactorRow>({ model: "twoFactor", where: [{ field: "userId", value: userId }] });

/** Whether the member has any way to confirm: a passkey, a proven authenticator app, or a proven address. */
async function hasMethod(context: Context, found: Found): Promise<boolean> {
  const user = found.user as { securityEmailVerifiedAt?: Date | null };
  if (user.securityEmailVerifiedAt) return true;
  if ((await twoFactorOf(context, found.user.id))?.verified === true) return true;
  return hasPasskey(context, found);
}

const hasPasskey = async (context: Context, found: Found): Promise<boolean> =>
  (await context.adapter.count({ model: "passkey", where: [{ field: "userId", value: found.user.id }] })) > 0;

/** Whether `kept` is this member's unexpired confirmation, by a passkey or, unless `passkeyOnly`, by a code. */
function freshFor(
  kept: { readonly value: string; readonly expiresAt: Date | string } | null,
  found: Found,
  passkeyOnly = false,
): boolean {
  const by = [confirmedBy(found.user.id, "passkey"), ...(passkeyOnly ? [] : [confirmedBy(found.user.id, "code")])];
  return kept !== null && by.includes(kept.value) && new Date(kept.expiresAt).getTime() > Date.now();
}

/**
 * The step-up state of the caller's session, the one check every gated action makes. `passkey_missing` (its name
 * predates the other methods): the member has no way to confirm at all. `passkey_required`: they have one and
 * confirmed none in the last five minutes. `passkeyOnly`: only an unset.sh passkey counts, both as the way to have
 * and as the confirmation; the latest confirmation decides, so a code after a passkey asks for the passkey again.
 */
export async function confirmationState(
  auth: Auth,
  headers: Headers,
  passkeyOnly = false,
): Promise<{ state: StepUp; found: Found | null }> {
  const found = await readSession(auth, headers);
  if (found === null) return { state: "no_session", found };
  const context = await auth.$context;
  const has = passkeyOnly ? await hasPasskey(context, found) : await hasMethod(context, found);
  if (!has) return { state: "passkey_missing", found };
  const kept = await context.internalAdapter.findVerificationValue(stepUpKey(found.session.id));
  return { state: freshFor(kept, found, passkeyOnly) ? "fresh" : "passkey_required", found };
}

/**
 * Whether the caller may add or remove a way to confirm: a fresh confirmation, or, with none to confirm with yet, a
 * session signed in within ten minutes. Null when they may.
 */
export async function changeGate(auth: Auth, headers: Headers): Promise<Gate | null> {
  return (await changeGateOf(auth, headers)).gate;
}

async function changeGateOf(auth: Auth, headers: Headers): Promise<{ gate: Gate | null; first: boolean }> {
  const { state, found } = await confirmationState(auth, headers);
  if (state === "passkey_missing") {
    const signedInAt = found === null ? 0 : new Date(found.session.createdAt).getTime();
    return { gate: Date.now() - signedInAt < FIRST_PASSKEY_SIGN_IN_S * 1000 ? null : "sign_in_again", first: true };
  }
  return { gate: state === "fresh" ? null : state, first: false };
}

/** `changeGate` alone for the member, then `change` when it lets them through, under `alone`. */
export async function gatedChange<T>(
  auth: Auth,
  alone: MethodChanges,
  headers: Headers,
  change: (found: Found, first: boolean) => Promise<T>,
): Promise<T | Gate> {
  const found = await readSession(auth, headers);
  if (found === null) return "no_session";
  return alone(found.user.id, async () => {
    const { gate, first } = await changeGateOf(auth, headers);
    return gate === null ? change(found, first) : gate;
  });
}

export async function takeConfirmation(
  auth: Auth,
  headers: Headers,
): Promise<"no_session" | "passkey_required" | null> {
  const found = await readSession(auth, headers);
  if (found === null) return "no_session";
  const context = await auth.$context;
  if (!(await hasMethod(context, found))) return null;
  const kept = await context.internalAdapter.consumeVerificationValue(stepUpKey(found.session.id));
  return freshFor(kept, found) ? null : "passkey_required";
}

/**
 * Keeps a confirmation against the session, by `method`, and, with `chatReset`, for that one chat hop's reset.
 */
export async function keepConfirmation(
  context: Context,
  found: Found,
  chatReset?: string,
  method: "passkey" | "code" = "code",
): Promise<void> {
  await keepVerification(context.internalAdapter, {
    identifier: stepUpKey(found.session.id),
    value: confirmedBy(found.user.id, method),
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
  alone: MethodChanges,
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

  /** Runs one code check under the lockout and the day's cap: every check counts until it proves right, which clears the count. */
  async function counted(userId: string, check: () => Promise<boolean | CodeRefusal>) {
    const day = codeDayKey(userId);
    if (!(await attempts.spend(day, WRONG_CODES_A_DAY, DAY_S))) return "locked" as const;
    if (!(await attempts.reserve(userId, LOCK_AFTER, LOCK_S))) {
      await attempts.refund(day);
      return "locked" as const;
    }
    let result: boolean | CodeRefusal | undefined;
    try {
      result = await check();
    } finally {
      const wrong = result === false || result === "code_refused";
      if (result === true) await attempts.clear(userId);
      else if (!wrong) await attempts.release(userId);
      if (!wrong) await attempts.refund(day);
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
   * or the address already had its codes for `purpose` today.
   */
  async function sendEmailCode(found: Found, email: string, purpose: EmailCode["purpose"], first = false) {
    const sends = codeMailKey(purpose, email);
    if (!(await attempts.spend(sends, EMAIL_CODES_A_DAY, DAY_S))) return "daily_limit" as const;
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const value: EmailCode = {
      hash: (await codes()).hash({ sessionId: found.session.id, purpose }, code),
      tries: 0,
      purpose,
      email,
      ...(first ? { first } : {}),
    };
    const key = emailCodeKey(found.session.id);
    if (!(await attempts.replace(key, JSON.stringify(value), EMAIL_CODE_S, EMAIL_RESEND_S))) {
      await attempts.refund(sends);
      return "too_soon" as const;
    }
    const result = await mail(email, code);
    // The day's slot goes back when nothing went out; the stored code and its minute's wait stay, so a failing mailer is
    // not retried in a loop, and a code that arrived after all still works.
    if (result === "failed" || result === "mail_unavailable") await attempts.refund(sends);
    return result === "failed" || result === "unanswered" ? ("mail_failed" as const) : result;
  }

  /** Checks this session's email code for `purpose`; a wrong one is kept with one more try, up to five. */
  async function checkEmailCode(found: Found, code: string, purpose: EmailCode["purpose"]) {
    const { same } = await codes();
    return attempts.judge<"code_expired" | "code_refused" | { email: string; first: boolean }>(
      emailCodeKey(found.session.id),
      (kept) => {
        if (kept === undefined) return { result: "code_expired" };
        const value = JSON.parse(kept) as EmailCode;
        if (value.purpose !== purpose || value.tries >= EMAIL_CODE_TRIES) return { result: "code_expired" };
        if (same(value.hash, { sessionId: found.session.id, purpose }, code))
          return { result: { email: value.email, first: value.first === true } };
        return { result: "code_refused", keep: JSON.stringify({ ...value, tries: value.tries + 1 }) };
      },
    );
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

  const verifiedEmailOf = (found: Found): string | null => {
    const user = found.user as { securityEmail?: string | null; securityEmailVerifiedAt?: Date | null };
    return user.securityEmailVerifiedAt ? (user.securityEmail ?? null) : null;
  };

  const gated = <T>(headers: Headers, change: (found: Found, first: boolean) => Promise<T>) =>
    gatedChange(auth, alone, headers, change);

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
      return gated(headers, async (found) => {
        const row = await twoFactorOf(await context, found.user.id);
        if (row === null) return "not_started" as const;
        if (row.verified === true) return "ok" as const;
        await noSessionSwap(found);
        return counted(found.user.id, async () => {
          try {
            return await usedOnce(await context, found.user.id, code, () =>
              asCaller(auth, headers, () => auth.api.verifyTOTP({ headers, body: { code } })),
            );
          } catch (error) {
            if (refusal(error) === "INVALID_CODE") return false;
            throw error;
          }
        });
      });
    },

    async removeAuthenticator(headers) {
      return gated(headers, async (found) => {
        // Not the plugin's `disableTwoFactor`, which swaps the session.
        const removed = await (
          await context
        ).adapter.deleteMany({
          model: "twoFactor",
          where: [{ field: "userId", value: found.user.id }],
        });
        return removed > 0 ? ("ok" as const) : ("not_found" as const);
      });
    },

    async newBackupCodes(headers) {
      const result = await gated(headers, async (found) => {
        if ((await twoFactorOf(await context, found.user.id))?.verified !== true) return "not_found" as const;
        return (await asCaller(auth, headers, () => auth.api.generateBackupCodes({ headers, body: {} }))).backupCodes;
      });
      return Array.isArray(result) ? { ok: true, backupCodes: result } : { ok: false, reason: result };
    },

    // Only the gate is checked alone: the code adds no method until verifyEmail, which checks again.
    async startEmail(headers, email) {
      const allowed = await gated(headers, (found, first) => Promise.resolve({ found, first }));
      return typeof allowed === "string" ? allowed : sendEmailCode(allowed.found, email, "setup", allowed.first);
    },

    // Proving the address confirms nothing: the change that started it was already gated. A code sent as the member's
    // first way to confirm expires once they have another.
    async verifyEmail(headers, code) {
      const found = await readSession(auth, headers);
      if (found === null) return "no_session";
      return alone(found.user.id, async () => {
        let proven: { email: string; first: boolean } | null = null;
        const result = await counted(found.user.id, async () => {
          const checked = await checkEmailCode(found, code, "setup");
          if (typeof checked === "string") return checked;
          proven = checked;
          return true;
        });
        if (result !== "ok" || proven === null) return result === "ok" ? "code_expired" : result;
        const { email, first } = proven as { email: string; first: boolean };
        const ctx = await context;
        if (first && (await hasMethod(ctx, (await readSession(auth, headers)) ?? found))) return "code_expired";
        await ctx.internalAdapter.updateUser(found.user.id, {
          securityEmail: email,
          securityEmailVerifiedAt: new Date(),
        });
        return "ok";
      });
    },

    async removeEmail(headers) {
      return gated(headers, async (found) => {
        if (verifiedEmailOf(found) === null) return "not_found" as const;
        await (
          await context
        ).internalAdapter.updateUser(found.user.id, {
          securityEmail: null,
          securityEmailVerifiedAt: null,
        });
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

    async confirm(headers, { method, code, chatReset }) {
      const asked = await readSession(auth, headers);
      if (asked === null) return "no_session";
      return alone(asked.user.id, async () => {
        // Read again: a method may have been removed or replaced while this waited, and no other change starts now.
        const found = await readSession(auth, headers);
        if (found === null) return "no_session";
        const ctx = await context;
        if (method === "email") {
          if (verifiedEmailOf(found) === null) return "method_missing";
        } else if ((await twoFactorOf(ctx, found.user.id))?.verified !== true) return "method_missing";
        else await noSessionSwap(found);
        const result = await counted(found.user.id, async () => {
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
        await keepConfirmation(ctx, found, chatReset);
        return "ok";
      });
    },
  };
}
