// Confirming a sensitive action, whatever the method: the step-up every gated action reads (`confirmationState`),
// and the methods beside a passkey (modules/confirmation/contracts.ts). An authenticator app and backup codes are
// Better Auth's two-factor plugin (better-auth 1.7.25 dist/plugins/two-factor), called through `auth.api.*` with the
// caller's own session; in that mode the plugin keeps no failure count and does not check that an app was proven
// (`verifyTwoFactor` session branch; totp `verifyTOTP`), so both are checked here. Email codes are this file's own:
// the plugin's would go to the user's placeholder address, and it swallows a failed send (otp `send2FaOTP`).
// Each success keeps the same verification row a passkey assertion keeps (`stepUpKey`), so a caller cannot tell which
// method confirmed.
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { APIError } from "better-auth/api";
import type { StepUp } from "../../modules/passkey/contracts.ts";
import type {
  CodeRefusal,
  ConfirmationsPort,
  DeletionCodeRefusal,
  Gate,
} from "../../modules/confirmation/contracts.ts";
import type { SendMail } from "../mail/index.ts";
import type { AccountEmail } from "../atproto/pds/email-check.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { CodeAttempts } from "./code-attempts.ts";
import {
  CHAT_RESET_S,
  chatResetKey,
  codeDayKey,
  codeMailKey,
  confirmedBy,
  emailCodeKey,
  FIRST_PASSKEY_SIGN_IN_S,
  STEP_UP_S,
  stepUpKey,
  usedTotpKey,
  type Auth,
} from "./better-auth.ts";

/** Ten wrong codes in a row, of any method, lock codes for fifteen minutes (NIST SP 800-63B rev 4 §3.2.2). */
const LOCK_AFTER = 10;
const LOCK_S = 15 * 60;
/** The lockout lifts by itself, so a stolen session would keep guessing: thirty wrong codes a day, then only a passkey. */
const WRONG_CODES_A_DAY = 30;
/** An email code counts for ten minutes and five tries, and the next one can be sent a minute after it. */
const EMAIL_CODE_S = 10 * 60;
const EMAIL_RESEND_S = 60;
const EMAIL_CODE_TRIES = 5;
/** One address gets at most five codes a day for each feature that sends them, whichever accounts ask. */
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
  readonly purpose: "setup" | "confirm" | "deletion";
  readonly email: string;
};

const sessionOf = (auth: Auth, headers: Headers) =>
  auth.api.getSession({ headers, query: { disableCookieCache: true } });
type Found = NonNullable<Awaited<ReturnType<typeof sessionOf>>>;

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

/** Which confirmations an action takes: only a passkey (`passkey`), any method (`any`), or any method and the
 * deletion code (`deletion`, deleting the account alone). */
type Accepts = "passkey" | "any" | "deletion";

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
  accepts: Accepts = passkeyOnly ? "passkey" : "any",
): Promise<{ state: StepUp; found: Found | null }> {
  const found = await sessionOf(auth, headers);
  if (found === null) return { state: "no_session", found };
  const context = await auth.$context;
  const has = accepts === "passkey" ? await hasPasskey(context, found) : await hasMethod(context, found);
  if (!has) return { state: "passkey_missing", found };
  const kept = await context.internalAdapter.findVerificationValue(stepUpKey(found.session.id));
  const by = [
    confirmedBy(found.user.id, "passkey"),
    ...(accepts === "passkey" ? [] : [confirmedBy(found.user.id, "code")]),
    ...(accepts === "deletion" ? [confirmedBy(found.user.id, "deletion")] : []),
  ];
  const fresh = kept !== null && by.includes(kept.value) && new Date(kept.expiresAt).getTime() > Date.now();
  return { state: fresh ? "fresh" : "passkey_required", found };
}

/**
 * Whether the caller may add or remove a way to confirm: a fresh confirmation, or, with none to confirm with yet, a
 * session signed in within ten minutes. Null when they may. `forDeletion`: the deletion code counts too.
 */
export async function changeGate(auth: Auth, headers: Headers, forDeletion = false): Promise<Gate | null> {
  const { state, found } = await confirmationState(auth, headers, false, forDeletion ? "deletion" : "any");
  if (state === "passkey_missing") {
    const signedInAt = found === null ? 0 : new Date(found.session.createdAt).getTime();
    return Date.now() - signedInAt < FIRST_PASSKEY_SIGN_IN_S * 1000 ? null : "sign_in_again";
  }
  return state === "fresh" ? null : state;
}

/**
 * Keeps a confirmation against the session, by `method`, and, with `chatReset`, for that one chat hop's reset.
 */
export async function keepConfirmation(
  context: Context,
  found: Found,
  chatReset?: string,
  method: "passkey" | "code" | "deletion" = "code",
): Promise<void> {
  await context.internalAdapter.createVerificationValue({
    identifier: stepUpKey(found.session.id),
    value: confirmedBy(found.user.id, method),
    expiresAt: new Date(Date.now() + STEP_UP_S * 1000),
  });
  if (chatReset !== undefined) {
    await context.internalAdapter.createVerificationValue({
      identifier: chatResetKey(found.session.id),
      value: chatReset,
      expiresAt: new Date(Date.now() + CHAT_RESET_S * 1000),
    });
  }
}

/** Why the PDS gave no address to send the deletion code to. */
function deletionRefusal(
  answer: Exclude<AccountEmail, { readonly email: string }>,
): DeletionCodeRefusal | "no_session" {
  switch (answer) {
    case "unconfirmed":
    case "unknown_scope":
      return "email_missing";
    case "unavailable":
      return "email_unavailable";
    case "ended":
      return "no_session";
    default: {
      const unexpected: never = answer;
      return unexpected;
    }
  }
}

/** Better Auth's refusal by its code, or null for anything else, which is thrown on. */
const refusal = (error: unknown): string | null =>
  error instanceof APIError ? String((error.body as { code?: unknown } | undefined)?.code ?? error.status) : null;

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const sameHash = (hex: string, code: string) => {
  const stored = Buffer.from(hex, "hex");
  const given = sha256(code);
  return stored.length === given.length && timingSafeEqual(stored, given);
};

/** The authenticator's URI with the member's own label, never the placeholder address the plugin puts there. */
export const labelled = (uri: string, label: string): string =>
  uri.replace(/^otpauth:\/\/totp\/[^?]*/, `otpauth://totp/Unset:${encodeURIComponent(label)}`);

export function createConfirmations(
  auth: Auth,
  sendMail: SendMail | undefined,
  attempts: CodeAttempts,
  /** The confirmed address on the member's PDS (adapters/atproto/pds/email-check.ts), for the deletion code only. */
  accountEmail: (did: Did) => Promise<AccountEmail>,
): ConfirmationsPort {
  const context = auth.$context;

  /**
   * The two-factor plugin swaps the caller's session for a new one when it sees `twoFactorEnabled` false (better-auth
   * 1.7.25 dist/plugins/two-factor/totp `verifyTOTP`). Web holds that session's token and the step-up is kept under its
   * id, so the flag is set true before any plugin call. It gates nothing here: the plugin's sign-in hook only watches
   * sign-in paths this app does not have (two-factor/index.mjs `signInPaths`).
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

  async function mail(to: string, code: string): Promise<"sent" | "mail_unavailable" | "mail_failed"> {
    if (sendMail === undefined) return "mail_unavailable";
    const sent = await sendMail(
      {
        to,
        subject: `Your Unset security code: ${code}`,
        text:
          `Your Unset security code is ${code}.\n\nIt works for ten minutes. If you didn't ask for it, you can ` +
          "ignore this email: nobody can use it without also being signed in to your account.\n",
      },
      AbortSignal.timeout(MAIL_DEADLINE_MS),
    );
    return sent === "sent" ? "sent" : "mail_failed";
  }

  /**
   * Sends a new code for `purpose`, replacing any code this session had, unless that one went out under a minute ago
   * or the address already had its codes for `purpose` today.
   */
  async function sendEmailCode(found: Found, email: string, purpose: EmailCode["purpose"]) {
    const sends = codeMailKey(purpose, email);
    if (!(await attempts.spend(sends, EMAIL_CODES_A_DAY, DAY_S))) return "daily_limit" as const;
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const value: EmailCode = { hash: sha256(code).toString("hex"), tries: 0, purpose, email };
    const key = emailCodeKey(found.session.id);
    if (!(await attempts.replace(key, JSON.stringify(value), EMAIL_CODE_S, EMAIL_RESEND_S))) {
      await attempts.refund(sends);
      return "too_soon" as const;
    }
    const result = await mail(email, code);
    // The day's slot goes back; the stored code and its minute's wait stay, so a failing mailer is not retried in a loop.
    if (result !== "sent") await attempts.refund(sends);
    return result;
  }

  /** Checks this session's email code for `purpose`; a wrong one is kept with one more try, up to five. */
  async function checkEmailCode(found: Found, code: string, purpose: EmailCode["purpose"]) {
    const adapter = (await context).internalAdapter;
    const kept = await adapter.consumeVerificationValue(emailCodeKey(found.session.id));
    if (kept === null || new Date(kept.expiresAt).getTime() <= Date.now()) return "code_expired" as const;
    const value = JSON.parse(kept.value) as EmailCode;
    if (value.purpose !== purpose || value.tries >= EMAIL_CODE_TRIES) return "code_expired" as const;
    if (sameHash(value.hash, code)) return { email: value.email };
    await adapter.createVerificationValue({
      identifier: emailCodeKey(found.session.id),
      value: JSON.stringify({ ...value, tries: value.tries + 1 }),
      expiresAt: new Date(kept.expiresAt),
    });
    return "code_refused" as const;
  }

  /**
   * Runs `verify` for an authenticator code and answers false when the member already confirmed with that code while it
   * could still be live. The plugin keeps no used codes in session mode (totp `verifyTOTP`). One tombstone row per code,
   * written first-writer-wins (`reserveVerificationValue`), so two requests with one code cannot both pass.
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

  /** Runs `change` only when `changeGate` lets the caller change their methods. */
  async function gated<T>(headers: Headers, change: (found: Found) => Promise<T>): Promise<T | Gate> {
    const gate = await changeGate(auth, headers);
    if (gate !== null) return gate;
    const found = await sessionOf(auth, headers);
    return found === null ? "no_session" : change(found);
  }

  return {
    async methods(headers) {
      const found = await sessionOf(auth, headers);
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
        const started = await auth.api.enableTwoFactor({ headers, body: { method: "totp" } });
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
              auth.api.verifyTOTP({ headers, body: { code } }),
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
        // Not the plugin's `disableTwoFactor`, which swaps the session (two-factor/index.mjs).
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
        return (await auth.api.generateBackupCodes({ headers, body: {} })).backupCodes;
      });
      return Array.isArray(result) ? { ok: true, backupCodes: result } : { ok: false, reason: result };
    },

    async startEmail(headers, email) {
      return gated(headers, (found) => sendEmailCode(found, email, "setup"));
    },

    // Proving the address confirms nothing: the change that started it was already gated.
    async verifyEmail(headers, code) {
      const found = await sessionOf(auth, headers);
      if (found === null) return "no_session";
      let proven: string | null = null;
      const result = await counted(found.user.id, async () => {
        const checked = await checkEmailCode(found, code, "setup");
        if (typeof checked === "string") return checked;
        proven = checked.email;
        return true;
      });
      if (result !== "ok" || proven === null) return result === "ok" ? "code_expired" : result;
      await (
        await context
      ).internalAdapter.updateUser(found.user.id, {
        securityEmail: proven,
        securityEmailVerifiedAt: new Date(),
      });
      return "ok";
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
      const found = await sessionOf(auth, headers);
      if (found === null) return "no_session";
      const email = verifiedEmailOf(found);
      if (email === null) return "method_missing";
      return sendEmailCode(found, email, "confirm");
    },

    // A member whose only way to confirm is a passkey cannot use it without script; this code, sent to the address
    // their PDS confirms, opens deleting the account and nothing else. Any other code method is theirs to use instead.
    async sendDeletionCode(headers) {
      const found = await sessionOf(auth, headers);
      if (found === null) return "no_session";
      const ctx = await context;
      const codes = verifiedEmailOf(found) !== null || (await twoFactorOf(ctx, found.user.id))?.verified === true;
      if (codes || !(await hasPasskey(ctx, found))) return "not_needed";
      const did = parseDid(String(found.session.did));
      if (did === null) return "no_session";
      const address = await accountEmail(did);
      if (typeof address !== "string") return sendEmailCode(found, address.email, "deletion");
      return deletionRefusal(address);
    },

    async confirmDeletion(headers, code) {
      const found = await sessionOf(auth, headers);
      if (found === null) return "no_session";
      const result = await counted(found.user.id, async () => {
        const checked = await checkEmailCode(found, code, "deletion");
        return typeof checked === "string" ? checked : true;
      });
      if (result !== "ok") return result;
      await keepConfirmation(await context, found, undefined, "deletion");
      return "ok";
    },

    async confirm(headers, { method, code, chatReset }) {
      const found = await sessionOf(auth, headers);
      if (found === null) return "no_session";
      const ctx = await context;
      if (method === "email") {
        if (verifiedEmailOf(found) === null) return "method_missing";
      } else if ((await twoFactorOf(ctx, found.user.id))?.verified !== true) return "method_missing";
      else await noSessionSwap(found);
      const result = await counted(found.user.id, async () => {
        if (method === "email") {
          const checked = await checkEmailCode(found, code, "confirm");
          return typeof checked === "string" ? checked : true;
        }
        try {
          if (method === "authenticator")
            return await usedOnce(ctx, found.user.id, code, () => auth.api.verifyTOTP({ headers, body: { code } }));
          await auth.api.verifyBackupCode({ headers, body: { code, disableSession: true } });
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
    },
  };
}
