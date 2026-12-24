// The confirmation routes' request and response schemas.
import { t } from "elysia";
import { DOOR_STATE } from "../../../domains/chat/ticket.ts";
import { Problem } from "../../../shared/http/problem.ts";
import { closed } from "../../../shared/http/schema.ts";
import { MAIL_ADDRESS } from "./contracts.ts";

export const MethodsBody = closed({
  passkeys: t.Integer({ minimum: 0 }),
  authenticator: t.Boolean(),
  backupCodes: t.Integer({ minimum: 0 }),
  email: t.Union([t.String(), t.Null()]),
});

/** Six digits from an app or an email, or a backup code (`xxxxx-xxxxx`, the plugin's own form). */
const Code = t.String({ minLength: 6, maxLength: 11, pattern: "^(?:[0-9]{6}|[A-Za-z0-9]{5}-[A-Za-z0-9]{5})$" });
const SixDigits = t.String({ pattern: "^[0-9]{6}$" });

export const AuthenticatorStarted = closed({
  /** The `otpauth:` URI the app reads, as a QR code or typed in. Its secret is shown once, here. */
  uri: t.String({ pattern: "^otpauth://totp/" }),
  backupCodes: t.Array(t.String()),
});
export const BackupCodes = closed({ backupCodes: t.Array(t.String()) });
export const CodeAnswer = closed({ code: SixDigits });
export const EmailBody = closed({ email: t.String({ minLength: 3, maxLength: 254, pattern: MAIL_ADDRESS }) });
export const ConfirmAnswer = closed({
  method: t.Union([t.Literal("authenticator"), t.Literal("email"), t.Literal("backup")]),
  code: Code,
  /** The chat door's one-time value of a "Start setup again" hop this confirmation is made for. */
  chatReset: t.Optional(t.String({ pattern: DOOR_STATE.source })),
  /** What it is made for, where a confirmation made for something else does not count. */
  purpose: t.Optional(t.Literal("account_deletion")),
});

const SHARED = {
  401: Problem(401, ["no_session"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
export const ReadRefused = { ...SHARED, 403: Problem(403, ["untrusted_origin", "forbidden"]) } as const;
/** Adding or removing a method: a fresh confirmation, by more than a mailed code if they have more, or for the first a recent sign-in. */
export const ChangeRefused = {
  ...SHARED,
  403: Problem(403, [
    "untrusted_origin",
    "forbidden",
    "sign_in_again",
    "passkey_required",
    "strong_confirmation_required",
  ]),
} as const;
export const CodeRefused = Problem(400, ["invalid_request", "code_refused", "code_expired"]);
export const Locked = Problem(429, ["locked"]);
export const TooSoon = Problem(429, ["too_soon", "daily_limit"]);
export const MailRefused = Problem(503, ["authorization_unavailable", "mail_unavailable", "mail_failed"]);
export const NotFound = Problem(404, ["not_found"]);
export const AlreadySet = Problem(409, ["already_set"]);
export const MethodMissing = Problem(403, ["untrusted_origin", "forbidden", "method_missing"]);
