// What the confirmation routes call: the ways a member confirms a sensitive action besides a passkey (an
// authenticator app, a code by email, a backup code), implemented by src/libs/auth/confirmations.ts. Every
// method writes the same step-up the passkey assertion writes, so gated actions (a chat ticket, deleting the account)
// take any of them through `PasskeysPort.stepUp`; changing the methods takes a mailed code only from a member with no
// other. Codes go out by `SendMail`,
// implemented by src/libs/mail/.
import type { ConfirmedFor } from "../passkey/contracts.ts";

/**
 * One plain address, `local@domain.example`: no white space, control character or sign that a mail reader takes for a
 * name, a comment, a quote, a group or a second address (RFC 5322 section 3.2.3), and no empty part in the domain,
 * whose other full stops (UTS 46) are refused too. Its code proves the rest.
 */
export const MAIL_ADDRESS = (() => {
  const refused = String.raw`\s@<>()\[\],;:"\\\u0000-\u001f\u007f`;
  const label = String.raw`[^${refused}.\u3002\uff0e\uff61]+`;
  return String.raw`^[^${refused}]{1,64}@${label}(?:\.${label})+$`;
})();

/** One plain-text message to one address, sent only when it is a `MAIL_ADDRESS`; no line breaks in any header value. */
export type Mail = { readonly to: string; readonly subject: string; readonly text: string };
/**
 * `sent` once the server accepted it. `failed`: it refused the message or was never reached, so nothing went out.
 * `unanswered`: the connection ended, ten seconds passed or `signal` aborted before it said, so the message may have gone out and is
 * never sent again by itself. Never throws.
 */
export type SendMail = (mail: Mail, signal?: AbortSignal) => Promise<"sent" | "failed" | "unanswered">;

/** The member's confirmation methods, as their settings show them. Secrets never leave backend. */
export type Methods = {
  readonly passkeys: number;
  /** An authenticator app the member proved with a code. */
  readonly authenticator: boolean;
  /** Backup codes left; they come with the authenticator app. */
  readonly backupCodes: number;
  /** The proven address codes go to. */
  readonly email: string | null;
};

/** A one-time code a member types: an authenticator or email code (six digits) or a backup code (`xxxxx-xxxxx`). */
export type CodeMethod = "authenticator" | "email" | "backup";

/**
 * Why a change to the methods was refused: `sign_in_again`, a member with no method yet whose session started more
 * than ten minutes ago; `passkey_required`, a member with a method who confirmed none in the last five minutes;
 * `strong_confirmation_required`, one who has a passkey or an authenticator app and confirmed with neither, nor with a
 * backup code, in that time: a mailed code does not count for them.
 */
export type Gate = "no_session" | "sign_in_again" | "passkey_required" | "strong_confirmation_required";

/**
 * Why a code was refused: `code_refused`, wrong; `code_expired`, none was sent, it ran out, or it had five wrong
 * tries; `locked`, ten wrong codes in a row in this session, for fifteen minutes, or the day's used up.
 */
export type CodeRefusal = "code_refused" | "code_expired" | "locked";

/** Sending mail: `mail_unavailable`, none is configured; `mail_failed`, the server refused or did not answer. */
export type MailRefusal = "mail_unavailable" | "mail_failed";

/**
 * Why no code was sent yet: `too_soon`, one went out under a minute ago; `daily_limit`, the address,
 * or this session, had its codes for this feature today.
 */
export type SendRefusal = "too_soon" | "daily_limit";

export type ConfirmationsPort = {
  methods(headers: Headers): Promise<{ ok: true; methods: Methods } | { ok: false; reason: "no_session" }>;
  /** Starts an authenticator app: its `otpauth:` URI, labelled `label`, and the backup codes, shown once. */
  startAuthenticator(
    headers: Headers,
    label: string,
  ): Promise<{ ok: true; uri: string; backupCodes: string[] } | { ok: false; reason: Gate | "already_set" }>;
  /** Proves the app with its code; until then it confirms nothing. `not_started`: no app was started. */
  finishAuthenticator(headers: Headers, code: string): Promise<"ok" | Gate | CodeRefusal | "not_started">;
  removeAuthenticator(headers: Headers): Promise<"ok" | Gate | "not_found">;
  /** New backup codes, replacing the old; `not_found` without an authenticator app. */
  newBackupCodes(
    headers: Headers,
  ): Promise<{ ok: true; backupCodes: string[] } | { ok: false; reason: Gate | "not_found" }>;
  /** Sends a code to `email`, which becomes the member's address once `verifyEmail` takes the code. */
  startEmail(headers: Headers, email: string): Promise<"sent" | SendRefusal | Gate | MailRefusal>;
  verifyEmail(headers: Headers, code: string): Promise<"ok" | "no_session" | CodeRefusal>;
  removeEmail(headers: Headers): Promise<"ok" | Gate | "not_found">;
  /** Sends a confirmation code to the member's proven address; `method_missing` without one. */
  sendCode(headers: Headers): Promise<"sent" | SendRefusal | "no_session" | "method_missing" | MailRefusal>;
  /**
   * Checks a code and keeps the confirmation against this session for five minutes, as a passkey assertion does.
   * With `chatReset`, it also counts, once and for a minute, for that chat hop's reset ticket; with a `purpose`, for that too.
   */
  confirm(
    headers: Headers,
    answer: {
      readonly method: CodeMethod;
      readonly code: string;
      readonly chatReset?: string;
      readonly purpose?: ConfirmedFor;
    },
  ): Promise<"ok" | "no_session" | "method_missing" | CodeRefusal>;
};
