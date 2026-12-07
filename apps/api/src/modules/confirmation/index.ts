// The caller's ways to confirm a sensitive action besides a passkey: an authenticator app (with its backup codes) and
// an email address for codes, and confirming with one of them. A confirmation counts five minutes for this session,
// exactly as a passkey assertion does (`POST /me/passkey-assertions`), for every action that asks for one
// (`passkey_required`): chat tickets, passkey and method changes, deleting the account. Each route asks the authorizer
// first; src/adapters/auth/confirmations.ts does the rest through Better Auth.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { ProfilesPort } from "../profile/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import {
  AlreadySet,
  AuthenticatorStarted,
  BackupCodes,
  ChangeRefused,
  CodeAnswer,
  CodeRefused,
  ConfirmAnswer,
  DeletionCodeMissing,
  DeletionMailRefused,
  EmailBody,
  Locked,
  TooSoon,
  MailRefused,
  MethodMissing,
  MethodsBody,
  NotFound,
  ReadRefused,
} from "./model.ts";
import type { ConfirmationsPort } from "./contracts.ts";

export type ConfirmationDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly confirmations: ConfirmationsPort;
  /** For the handle the member's authenticator app labels the account with. */
  readonly profiles: Pick<ProfilesPort, "get">;
  readonly authorizer: Authorizer;
};

const MANAGE = { resource: "account", action: "manage_security" } as const;
const GATE =
  "`passkey_required`: the member has a way to confirm and used none in the last five minutes; `sign_in_again`: " +
  "they have none yet and signed in more than ten minutes ago.";
const CODES =
  "`code_refused`: wrong. `code_expired`: none was sent, it ran out, or it had five wrong tries. `locked`: " +
  "ten wrong codes in a row, of any method; codes are refused for fifteen minutes.";

export function confirmationRoutes({ sessions, confirmations, profiles, authorizer }: ConfirmationDeps) {
  return new Elysia({ name: "confirmation" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/confirmation-methods",
      {
        authz: MANAGE,
        response: { 200: MethodsBody, 401: ReadRefused[401], 403: ReadRefused[403], 503: ReadRefused[503], ...ALWAYS },
        detail: {
          summary: "The caller's ways to confirm a sensitive action",
          description:
            "How many passkeys, whether a proven authenticator app, how many backup codes are left, and the proven " +
            "address codes go to. No secret leaves backend.",
          tags: ["confirmation"],
        },
      },
      async ({ request, status }) => {
        const result = await confirmations.methods(request.headers);
        return result.ok ? result.methods : status(401, problem(401, result.reason));
      },
    )
    .post(
      "/me/authenticator-registrations",
      {
        authz: MANAGE,
        response: {
          201: AuthenticatorStarted,
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          409: AlreadySet,
          ...ALWAYS,
        },
        detail: {
          summary: "Start adding an authenticator app",
          description:
            "Wraps Better Auth's two-factor `auth.api.enableTwoFactor` (TOTP). `uri` is the `otpauth:` URI the " +
            "app reads, labelled with the member's handle; `backupCodes` are shown this once. Nothing confirms with " +
            `it until \`PUT /me/authenticator\` proves it. Starting again replaces an unproven one. ${GATE} ` +
            "`already_set`: the member has a proven app.",
          tags: ["confirmation"],
        },
      },
      async ({ session, request, status }) => {
        const profile = await profiles.get(session.did);
        const label = profile.ok ? (profile.profile.handle ?? session.did) : session.did;
        const result = await confirmations.startAuthenticator(request.headers, label);
        if (result.ok) return status(201, { uri: result.uri, backupCodes: result.backupCodes });
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
          case "passkey_required":
            return status(403, problem(403, reason));
          case "already_set":
            return status(409, problem(409, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .put(
      "/me/authenticator",
      {
        authz: MANAGE,
        parse: "json",
        body: CodeAnswer,
        response: {
          204: t.Undefined(),
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          429: Locked,
          ...ALWAYS,
          400: CodeRefused,
        },
        detail: {
          summary: "Prove the started authenticator app with its code",
          description:
            "Wraps the plugin's `auth.api.verifyTOTP`. Proving it confirms nothing by itself. `code_expired` also " +
            `means no app was started. ${CODES} ${GATE}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, body, status }) => {
        const result = await confirmations.finishAuthenticator(request.headers, body.code);
        if (result === "ok") return status(204, undefined);
        const reason = result === "not_started" ? "code_expired" : result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
          case "passkey_required":
            return status(403, problem(403, reason));
          case "code_refused":
          case "code_expired":
            return status(400, problem(400, reason));
          case "locked":
            return status(429, problem(429, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .delete(
      "/me/authenticator",
      {
        authz: MANAGE,
        response: {
          204: t.Undefined(),
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          404: NotFound,
          ...ALWAYS,
        },
        detail: {
          summary: "Remove the authenticator app and its backup codes",
          description: `Deletes the plugin's row; never its \`disableTwoFactor\`, which would swap the session. ${GATE}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, status }) => {
        const result = await confirmations.removeAuthenticator(request.headers);
        if (result === "ok") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "sign_in_again":
          case "passkey_required":
            return status(403, problem(403, result));
          case "not_found":
            return status(404, problem(404, result));
          default:
            return unreachable(result);
        }
      },
    )
    .post(
      "/me/backup-codes",
      {
        authz: MANAGE,
        response: {
          201: BackupCodes,
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          404: NotFound,
          ...ALWAYS,
        },
        detail: {
          summary: "Replace the backup codes",
          description:
            "Wraps the plugin's `auth.api.generateBackupCodes`: ten new codes, shown this once; the old ones stop " +
            `working. \`not_found\`: no proven authenticator app. ${GATE}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, status }) => {
        const result = await confirmations.newBackupCodes(request.headers);
        if (result.ok) return status(201, { backupCodes: result.backupCodes });
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
          case "passkey_required":
            return status(403, problem(403, reason));
          case "not_found":
            return status(404, problem(404, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .post(
      "/me/security-email-registrations",
      {
        authz: MANAGE,
        parse: "json",
        body: EmailBody,
        response: {
          204: t.Undefined(),
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          ...ALWAYS,
          429: TooSoon,
          503: MailRefused,
        },
        detail: {
          summary: "Send a code to a new address for confirmation codes",
          description:
            "The address replaces the member's current one once `PUT /me/security-email` takes the code, sent now " +
            "and good for ten minutes. It does not change the member's sign-in server or its email. " +
            "`too_soon`: a code went out under a minute ago. `daily_limit`: the address had five codes for this today. " +
            `\`mail_unavailable\`: no mail server is configured; \`mail_failed\`: it did not take the message. ${GATE}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, body, status }) => {
        const result = await confirmations.startEmail(request.headers, body.email.trim());
        if (result === "sent") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "sign_in_again":
          case "passkey_required":
            return status(403, problem(403, result));
          case "too_soon":
          case "daily_limit":
            return status(429, problem(429, result));
          case "mail_unavailable":
          case "mail_failed":
            return status(503, problem(503, result));
          default:
            return unreachable(result);
        }
      },
    )
    .put(
      "/me/security-email",
      {
        authz: MANAGE,
        parse: "json",
        body: CodeAnswer,
        response: {
          204: t.Undefined(),
          401: ReadRefused[401],
          403: ReadRefused[403],
          503: ReadRefused[503],
          429: Locked,
          ...ALWAYS,
          400: CodeRefused,
        },
        detail: {
          summary: "Prove the new address with its code",
          description: `The address becomes the one codes go to. Proving it confirms nothing by itself. ${CODES}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, body, status }) => {
        const result = await confirmations.verifyEmail(request.headers, body.code);
        if (result === "ok") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "code_refused":
          case "code_expired":
            return status(400, problem(400, result));
          case "locked":
            return status(429, problem(429, result));
          default:
            return unreachable(result);
        }
      },
    )
    .delete(
      "/me/security-email",
      {
        authz: MANAGE,
        response: {
          204: t.Undefined(),
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          404: NotFound,
          ...ALWAYS,
        },
        detail: {
          summary: "Stop sending confirmation codes by email",
          description: `Forgets the address. ${GATE}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, status }) => {
        const result = await confirmations.removeEmail(request.headers);
        if (result === "ok") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "sign_in_again":
          case "passkey_required":
            return status(403, problem(403, result));
          case "not_found":
            return status(404, problem(404, result));
          default:
            return unreachable(result);
        }
      },
    )
    .post(
      "/me/confirmation-codes",
      {
        authz: MANAGE,
        response: {
          204: t.Undefined(),
          401: ReadRefused[401],
          403: MethodMissing,
          ...ALWAYS,
          429: TooSoon,
          503: MailRefused,
        },
        detail: {
          summary: "Email a confirmation code to the caller's proven address",
          description:
            "Good for ten minutes and five tries; a new one replaces it. `method_missing`: no proven address. " +
            "`too_soon`, `daily_limit`, `mail_unavailable`, `mail_failed` as on `POST /me/security-email-registrations`; " +
            "the daily limit counts confirmation codes apart from codes that prove an address.",
          tags: ["confirmation"],
        },
      },
      async ({ request, status }) => {
        const result = await confirmations.sendCode(request.headers);
        if (result === "sent") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "method_missing":
            return status(403, problem(403, result));
          case "too_soon":
          case "daily_limit":
            return status(429, problem(429, result));
          case "mail_unavailable":
          case "mail_failed":
            return status(503, problem(503, result));
          default:
            return unreachable(result);
        }
      },
    )
    .post(
      "/me/deletion-codes",
      {
        authz: MANAGE,
        response: {
          204: t.Undefined(),
          401: ReadRefused[401],
          403: DeletionCodeMissing,
          ...ALWAYS,
          429: TooSoon,
          503: DeletionMailRefused,
        },
        detail: {
          summary: "Email a code that confirms deleting the account, for a member whose only way is a passkey",
          description:
            "A passkey needs script; this is the way without it. The code goes to the address the member's PDS " +
            "confirms (com.atproto.server.getSession, which needs `account:email` in their grant), read now and " +
            "kept only with the code. `not_needed`: the member has another code method, or no passkey. " +
            "`email_missing`: no confirmed address reached Unset. `email_unavailable`: the PDS did not answer. " +
            "`too_soon`, `daily_limit`, `mail_unavailable`, `mail_failed` as on `POST /me/confirmation-codes`, " +
            "counted apart from it.",
          tags: ["confirmation"],
        },
      },
      async ({ request, status }) => {
        const result = await confirmations.sendDeletionCode(request.headers);
        if (result === "sent") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "not_needed":
          case "email_missing":
            return status(403, problem(403, result));
          case "too_soon":
          case "daily_limit":
            return status(429, problem(429, result));
          case "mail_unavailable":
          case "mail_failed":
          case "email_unavailable":
            return status(503, problem(503, result));
          default:
            return unreachable(result);
        }
      },
    )
    .post(
      "/me/deletion-confirmations",
      {
        authz: MANAGE,
        parse: "json",
        body: CodeAnswer,
        response: {
          204: t.Undefined(),
          401: ReadRefused[401],
          403: ReadRefused[403],
          503: ReadRefused[503],
          429: Locked,
          ...ALWAYS,
          400: CodeRefused,
        },
        detail: {
          summary: "Confirm deleting the account with the deletion code",
          description:
            "The code from `POST /me/deletion-codes`. For five minutes this session may delete the account " +
            `(\`DELETE /me/account\`), and nothing else: every other gated action still asks for the passkey. ${CODES}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, body, status }) => {
        const result = await confirmations.confirmDeletion(request.headers, body.code);
        if (result === "ok") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "code_refused":
          case "code_expired":
            return status(400, problem(400, result));
          case "locked":
            return status(429, problem(429, result));
          default:
            return unreachable(result);
        }
      },
    )
    .post(
      "/me/confirmations",
      {
        authz: MANAGE,
        parse: "json",
        body: ConfirmAnswer,
        response: {
          204: t.Undefined(),
          401: ReadRefused[401],
          403: MethodMissing,
          503: ReadRefused[503],
          429: Locked,
          ...ALWAYS,
          400: CodeRefused,
        },
        detail: {
          summary: "Confirm with a code: this session may do a sensitive action for five minutes",
          description:
            "`authenticator`: the app's current code (the plugin's `auth.api.verifyTOTP`); `email`: the code from " +
            "`POST /me/confirmation-codes`; `backup`: one backup code, used up (`auth.api.verifyBackupCode`). Kept " +
            "against this session server-side, the same as a passkey assertion. `method_missing`: the member has no " +
            `such method. \`chatReset\` as on \`POST /me/passkey-assertions\`. ${CODES}`,
          tags: ["confirmation"],
        },
      },
      async ({ request, body, status }) => {
        const result = await confirmations.confirm(request.headers, body);
        if (result === "ok") return status(204, undefined);
        switch (result) {
          case "no_session":
            return status(401, problem(401, result));
          case "method_missing":
            return status(403, problem(403, result));
          case "code_refused":
          case "code_expired":
            return status(400, problem(400, result));
          case "locked":
            return status(429, problem(429, result));
          default:
            return unreachable(result);
        }
      },
    );
}
