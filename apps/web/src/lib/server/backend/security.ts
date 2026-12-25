import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped } from "./responses.ts";

type PasskeyCodes = CodesOf<
  | Api["me"]["passkeys"]["get"]
  | Api["me"]["passkeys"]["post"]
  | Api["me"]["passkey-registrations"]["post"]
  | Api["me"]["passkeys"][":id"]["patch"]
  | Api["me"]["passkeys"][":id"]["delete"]
  | Api["me"]["passkey-assertions"]["options"]["post"]
  | Api["me"]["passkey-assertions"]["post"]
>;
type ConfirmCodes = CodesOf<
  | Api["me"]["confirmation-methods"]["get"]
  | Api["me"]["authenticator-registrations"]["post"]
  | Api["me"]["authenticator"]["put"]
  | Api["me"]["authenticator"]["delete"]
  | Api["me"]["backup-codes"]["post"]
  | Api["me"]["security-email-registrations"]["post"]
  | Api["me"]["security-email"]["put"]
  | Api["me"]["security-email"]["delete"]
  | Api["me"]["confirmation-codes"]["post"]
  | Api["me"]["confirmations"]["post"]
>;
type DeviceCodes = CodesOf<
  Api["me"]["sessions"]["get"] | Api["me"]["sessions"][":id"]["delete"] | Api["me"]["sessions"]["delete"]
>;
type AccountDeleteCodes = CodesOf<Api["me"]["account"]["delete"]>;
type DeletionRequestCodes = CodesOf<
  | Api["me"]["account"]["deletion-request"]["get"]
  | Api["me"]["account"]["deletion-request"]["post"]
  | Api["me"]["account"]["deletion-request"]["delete"]
>;
type ExportCodes = CodesOf<Api["me"]["export"]["post"]>;

const PASSKEY = {
  no_session: "login.session_ended",
  forbidden: "security.forbidden",
  authorization_unavailable: "security.unavailable",
  sign_in_again: "security.sign_in_again",
  ceremony_expired: "security.expired",
  passkey_refused: "security.refused",
  invalid_request: "security.invalid",
  not_found: "security.not_found",
  failed: "security.unavailable",
  passkey_required: "security.passkey_required",
  strong_confirmation_required: "security.strong_confirmation_required",
  passkey_missing: "security.passkey_missing",
} as const satisfies Record<PasskeyCodes, ErrorCode>;
const CONFIRM = {
  no_session: "login.session_ended",
  forbidden: "security.forbidden",
  authorization_unavailable: "security.unavailable",
  sign_in_again: "security.sign_in_again",
  passkey_required: "security.passkey_required",
  strong_confirmation_required: "security.strong_confirmation_required",
  invalid_request: "security.code_refused",
  code_refused: "security.code_refused",
  code_expired: "security.code_expired",
  locked: "security.locked",
  too_soon: "security.too_soon",
  daily_limit: "security.daily_limit",
  not_found: "security.not_found",
  already_set: "security.already_set",
  method_missing: "security.method_missing",
  mail_unavailable: "security.mail_unavailable",
  mail_failed: "security.mail_failed",
  failed: "security.unavailable",
} as const satisfies Record<ConfirmCodes, ErrorCode>;
const DEVICE = {
  no_session: "login.session_ended",
  forbidden: "devices.forbidden",
  authorization_unavailable: "devices.unavailable",
  sign_in_again: "devices.sign_in_again",
  current_session: "devices.current",
  passkey_required: "security.passkey_required",
  not_found: "devices.not_found",
  invalid_request: "devices.not_found",
  failed: "devices.unavailable",
} as const satisfies Record<DeviceCodes, ErrorCode>;
const ACCOUNT_DELETE = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  forbidden: "account.forbidden",
  sign_in_again: "account.sign_in_again",
  passkey_required: "security.passkey_required",
  deletion_waiting: "account.deletion_waiting",
  deletion_changed: "account.deletion_changed",
  authorization_unavailable: "account.unavailable",
  // A step of the erasure did not finish; trying again is safe.
  failed: "account.delete_failed",
  records_failed: "account.records_failed",
  records_refused: "account.records_refused",
  // Web sends only values the route takes, so it never gets this.
  invalid_request: "account.unavailable",
} as const satisfies Record<AccountDeleteCodes, ErrorCode>;
const DELETION_REQUEST = {
  no_session: "login.session_ended",
  forbidden: "account.forbidden",
  sign_in_again: "account.request_sign_in_again",
  not_needed: "account.not_needed",
  not_found: "account.no_request",
  deletion_begun: "account.deletion_begun",
  authorization_unavailable: "account.unavailable",
  invalid_request: "account.unavailable",
  failed: "account.unavailable",
} as const satisfies Record<DeletionRequestCodes, ErrorCode>;

const EXPORT = {
  no_session: "login.session_ended",
  forbidden: "export.forbidden",
  sign_in_again: "export.sign_in_again",
  passkey_required: "export.passkey_required",
  authorization_unavailable: "export.unavailable",
  busy: "export.unavailable",
  invalid_request: "export.unavailable",
  failed: "export.unavailable",
} as const satisfies Record<ExportCodes, ErrorCode>;

export function createSecurity(client: BackendClient) {
  const { api, as } = client;
  return {
    passkeys: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.passkeys.get(as(token, deadline)),
        PASSKEY,
        (data) => ({ passkeys: data.data }),
      ),

    confirmMethods: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["confirmation-methods"].get(as(token, deadline)),
        CONFIRM,
        (data) => ({ methods: data }),
      ),

    /** The member's signed-in browsers, newest first. Refused with `devices.sign_in_again` after a day. */
    devices: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.sessions.get(as(token, deadline)),
        DEVICE,
        (data) => ({ devices: data.data }),
      ),

    /**
     * Everything unset.sh keeps about the member, as one JSON object to download as it is. Refused with
     * `export.sign_in_again` when the sign-in is more than a day old. Any other try uses up the confirmation, unless the
     * API gathers as many exports as it can.
     */
    exportData: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.export.post(undefined, as(token, deadline)),
        EXPORT,
        (data) => ({ data }),
      ),

    /** The pending deletion request, the deletion that has begun and is not over, how long a new one waits and stays usable, and what deletion removes and keeps. */
    deletionState: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.account["deletion-request"].get(as(token, deadline)),
        DELETION_REQUEST,
        (data) => ({
          state: data,
        }),
      ),

    /** Starts adding a passkey. Refused with `security.sign_in_again` when the sign-in is more than a day old. */
    startPasskey: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["passkey-registrations"].post(undefined, as(token, deadline)),
        PASSKEY,
        (data) => ({ registration: data }),
      ),

    /** Finishes it with the authenticator's answer, WebAuthn's `RegistrationResponseJSON`, checked by backend. */
    addPasskey: (token: string, confirmation: Api["me"]["passkeys"]["post"]["body"], deadline: AbortSignal) =>
      answer(
        () => api.me.passkeys.post(confirmation, as(token, deadline)),
        PASSKEY,
        (data) => ({ passkey: data }),
      ),

    renamePasskey: (token: string, id: string, name: string, deadline: AbortSignal) =>
      answer(
        () => api.me.passkeys({ id }).patch({ name }, as(token, deadline)),
        PASSKEY,
        (data) => ({ passkey: data }),
      ),

    removePasskey: (token: string, id: string, deadline: AbortSignal) =>
      answer(() => api.me.passkeys({ id }).delete(undefined, as(token, deadline)), PASSKEY),

    /** Starts a passkey assertion for this session: `options` for `navigator.credentials.get`, `ceremony` kept here. */
    startPasskeyCheck: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["passkey-assertions"].options.post(undefined, as(token, deadline)),
        PASSKEY,
        (data) => ({ check: data }),
      ),

    /**
     * Finishes it with WebAuthn's `AuthenticationResponseJSON`: this session may change passkeys or open chat for 5 min.
     * `chatReset`: the chat hop's one-time value whose "Start setup again" it is made for, once.
     */
    checkPasskey: (
      token: string,
      confirmation: Api["me"]["passkey-assertions"]["post"]["body"],
      deadline: AbortSignal,
    ) => answer(() => api.me["passkey-assertions"].post(confirmation, as(token, deadline)), PASSKEY),

    /** Starts an authenticator app: its `otpauth:` URI and backup codes, shown once. */
    startAuthenticator: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["authenticator-registrations"].post(undefined, as(token, deadline)),
        CONFIRM,
        (data) => data,
      ),

    finishAuthenticator: (token: string, code: string, deadline: AbortSignal) =>
      answer(() => api.me.authenticator.put({ code }, as(token, deadline)), CONFIRM),

    removeAuthenticator: (token: string, deadline: AbortSignal) =>
      answer(() => api.me.authenticator.delete(undefined, as(token, deadline)), CONFIRM),

    newBackupCodes: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["backup-codes"].post(undefined, as(token, deadline)),
        CONFIRM,
        (data) => ({ backupCodes: data.backupCodes }),
      ),

    /** Mails a code to `email`, which becomes the member's address once `verifySecurityEmail` takes it. */
    startSecurityEmail: (token: string, email: string, deadline: AbortSignal) =>
      answer(() => api.me["security-email-registrations"].post({ email }, as(token, deadline)), CONFIRM),

    verifySecurityEmail: (token: string, code: string, deadline: AbortSignal) =>
      answer(() => api.me["security-email"].put({ code }, as(token, deadline)), CONFIRM),

    removeSecurityEmail: (token: string, deadline: AbortSignal) =>
      answer(() => api.me["security-email"].delete(undefined, as(token, deadline)), CONFIRM),

    /** Mails a confirmation code to the member's proven address. */
    sendConfirmCode: (token: string, deadline: AbortSignal) =>
      answer(() => api.me["confirmation-codes"].post(undefined, as(token, deadline)), CONFIRM),

    /** Confirms with a code: this session may change passkeys, open chat or delete the account for 5 min. */
    checkCode: (token: string, confirmation: Api["me"]["confirmations"]["post"]["body"], deadline: AbortSignal) =>
      answer(() => api.me.confirmations.post(confirmation, as(token, deadline)), CONFIRM),

    /** Signs out another of the member's browsers; this one signs out with `signOut` instead. */
    endDevice: (token: string, id: string, deadline: AbortSignal) =>
      answer(() => api.me.sessions({ id }).delete(undefined, as(token, deadline)), DEVICE),

    /** Signs out every other browser and, for now, disconnects every agent; needs a confirmation in the last five minutes. */
    endOtherDevices: (token: string, deadline: AbortSignal) =>
      answer(() => api.me.sessions.delete(undefined, as(token, deadline)), DEVICE),

    /**
     * Deletes the member's unset.sh account and everything unset.sh keeps about them; their AT Protocol account stays on
     * their sign-in server. Refused with `account.sign_in_again` when the sign-in is more than a day old.
     * With `records: "delete"`, what unset wrote on the member's PDS goes first; if that fails, the account stays. A
     * deletion that began so and stopped goes on so, unless `records` is "keep". `begun`: whether the member was told that
     * one has begun; when that is not so, nothing is deleted (`account.deletion_changed`).
     * `finished: false`: the member is signed out everywhere and the rest is deleted without them.
     * `recordsLeft`: some records stay on the member's PDS, or in others' spaces, that unset may not delete.
     */
    deleteAccount: (
      token: string,
      deadline: AbortSignal,
      query: { readonly records?: "delete" | "keep"; readonly begun?: "yes" | "no" } = {},
    ) =>
      call(async () => {
        const result = await api.me.account.delete(undefined, {
          ...as(token, deadline),
          query,
        });
        if (result.error) return mapped(result.error, ACCOUNT_DELETE);
        // A 204 has no body.
        const recordsLeft = typeof result.data === "object" && result.data?.recordsLeft === true;
        return { ok: true as const, finished: result.status !== 202, recordsLeft };
      }),

    /**
     * Asks to delete the account without a confirmation, for a member who cannot use theirs. Refused with
     * `account.request_sign_in_again` past ten minutes from sign-in, and `account.not_needed` when they can delete now.
     */
    requestDeletion: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.account["deletion-request"].post(undefined, as(token, deadline)),
        DELETION_REQUEST,
        (data) => ({ request: data }),
      ),

    /** Cancels the deletion request `id`; `account.no_request` when it is no longer pending. */
    cancelDeletion: (token: string, id: string, deadline: AbortSignal) =>
      answer(
        () => api.me.account["deletion-request"].delete({}, { ...as(token, deadline), query: { id } }),
        DELETION_REQUEST,
      ),
  };
}
