import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts, Device, Passkey } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type SecurityMethods =
  | "passkeys"
  | "startPasskey"
  | "addPasskey"
  | "renamePasskey"
  | "removePasskey"
  | "startPasskeyCheck"
  | "checkPasskey"
  | "confirmMethods"
  | "startAuthenticator"
  | "finishAuthenticator"
  | "removeAuthenticator"
  | "newBackupCodes"
  | "startSecurityEmail"
  | "verifySecurityEmail"
  | "removeSecurityEmail"
  | "sendConfirmCode"
  | "checkCode"
  | "devices"
  | "endDevice"
  | "endOtherDevices"
  | "deleteAccount"
  | "deletionState"
  | "requestDeletion"
  | "cancelDeletion"
  | "exportData";

type PasskeyCodes =
  | CodesOf<Api["me"]["passkeys"]["get"]>
  | CodesOf<Api["me"]["passkeys"]["post"]>
  | CodesOf<Api["me"]["passkey-registrations"]["post"]>
  | CodesOf<Api["me"]["passkeys"][":id"]["patch"]>
  | CodesOf<Api["me"]["passkeys"][":id"]["delete"]>
  | CodesOf<Api["me"]["passkey-assertions"]["options"]["post"]>
  | CodesOf<Api["me"]["passkey-assertions"]["post"]>;
type ConfirmCodes =
  | CodesOf<Api["me"]["confirmation-methods"]["get"]>
  | CodesOf<Api["me"]["authenticator-registrations"]["post"]>
  | CodesOf<Api["me"]["authenticator"]["put"]>
  | CodesOf<Api["me"]["authenticator"]["delete"]>
  | CodesOf<Api["me"]["backup-codes"]["post"]>
  | CodesOf<Api["me"]["security-email-registrations"]["post"]>
  | CodesOf<Api["me"]["security-email"]["put"]>
  | CodesOf<Api["me"]["security-email"]["delete"]>
  | CodesOf<Api["me"]["confirmation-codes"]["post"]>
  | CodesOf<Api["me"]["confirmations"]["post"]>;
type DeviceCodes =
  | CodesOf<Api["me"]["sessions"]["get"]>
  | CodesOf<Api["me"]["sessions"][":id"]["delete"]>
  | CodesOf<Api["me"]["sessions"]["delete"]>;
type AccountDeleteCodes = CodesOf<Api["me"]["account"]["delete"]>;
type DeletionRequestCodes =
  | CodesOf<Api["me"]["account"]["deletion-request"]["get"]>
  | CodesOf<Api["me"]["account"]["deletion-request"]["post"]>
  | CodesOf<Api["me"]["account"]["deletion-request"]["delete"]>;
type ExportCodes = CodesOf<Api["me"]["export"]["get"]>;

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
  passkey_missing: "security.passkey_missing",
} as const satisfies Record<PasskeyCodes, ErrorCode>;
const CONFIRM = {
  no_session: "login.session_ended",
  forbidden: "security.forbidden",
  authorization_unavailable: "security.unavailable",
  sign_in_again: "security.sign_in_again",
  passkey_required: "security.passkey_required",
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
  forbidden: "account.forbidden",
  sign_in_again: "account.sign_in_again",
  passkey_required: "security.passkey_required",
  deletion_waiting: "account.deletion_waiting",
  authorization_unavailable: "account.unavailable",
  // A step of the erasure did not finish; trying again is safe.
  failed: "account.delete_failed",
  records_failed: "account.records_failed",
  // Web sends only the one `records` value the route takes, so it never gets this.
  invalid_request: "account.unavailable",
} as const satisfies Record<AccountDeleteCodes, ErrorCode>;
const DELETION_REQUEST = {
  no_session: "login.session_ended",
  forbidden: "account.forbidden",
  sign_in_again: "account.request_sign_in_again",
  not_needed: "account.not_needed",
  not_found: "account.no_request",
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
  invalid_request: "export.unavailable",
  failed: "export.unavailable",
} as const satisfies Record<ExportCodes, ErrorCode>;

export function createSecurity(client: BackendClient): Pick<Accounts, SecurityMethods> {
  const { api, as } = client;

  return {
    passkeys: (token, deadline) =>
      call(async () => {
        const result = await api.me.passkeys.get(as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return {
          ok: true,
          passkeys: result.data.data.map((p): Passkey => ({ ...p })),
        };
      }),

    startPasskey: (token, deadline) =>
      call(async () => {
        const result = await api.me["passkey-registrations"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, registration: result.data };
      }),

    addPasskey: (token, answer, deadline) =>
      call(async () => {
        const result = await api.me.passkeys.post(answer, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, passkey: result.data };
      }),

    renamePasskey: (token, id, name, deadline) =>
      call(async () => {
        const result = await api.me.passkeys({ id }).patch({ name }, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, passkey: result.data };
      }),

    removePasskey: (token, id, deadline) =>
      call(async () => {
        const result = await api.me.passkeys({ id }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true };
      }),

    startPasskeyCheck: (token, deadline) =>
      call(async () => {
        const result = await api.me["passkey-assertions"].options.post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, check: result.data };
      }),

    checkPasskey: (token, answer, deadline) =>
      call(async () => {
        const result = await api.me["passkey-assertions"].post(answer, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true };
      }),

    confirmMethods: (token, deadline) =>
      call(async () => {
        const result = await api.me["confirmation-methods"].get(as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true, methods: result.data };
      }),

    startAuthenticator: (token, deadline) =>
      call(async () => {
        const result = await api.me["authenticator-registrations"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true, ...result.data };
      }),

    finishAuthenticator: (token, code, deadline) =>
      call(async () => {
        const result = await api.me.authenticator.put({ code }, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    removeAuthenticator: (token, deadline) =>
      call(async () => {
        const result = await api.me.authenticator.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    newBackupCodes: (token, deadline) =>
      call(async () => {
        const result = await api.me["backup-codes"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true, backupCodes: result.data.backupCodes };
      }),

    startSecurityEmail: (token, email, deadline) =>
      call(async () => {
        const result = await api.me["security-email-registrations"].post({ email }, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    verifySecurityEmail: (token, code, deadline) =>
      call(async () => {
        const result = await api.me["security-email"].put({ code }, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    removeSecurityEmail: (token, deadline) =>
      call(async () => {
        const result = await api.me["security-email"].delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    sendConfirmCode: (token, deadline) =>
      call(async () => {
        const result = await api.me["confirmation-codes"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    checkCode: (token, answer, deadline) =>
      call(async () => {
        const result = await api.me.confirmations.post(answer, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    devices: (token, deadline) =>
      call(async () => {
        const result = await api.me.sessions.get(as(token, deadline));
        if (result.error) return mapped(result.error, DEVICE);
        return {
          ok: true,
          devices: result.data.data.map((d): Device => ({ ...d })),
        };
      }),

    endDevice: (token, id, deadline) =>
      call(async () => {
        const result = await api.me.sessions({ id }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, DEVICE);
        return { ok: true };
      }),

    endOtherDevices: (token, deadline) =>
      call(async () => {
        const result = await api.me.sessions.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, DEVICE);
        return { ok: true };
      }),

    exportData: (token, deadline) =>
      call(async () => {
        const result = await api.me.export.get(as(token, deadline));
        if (result.error) return mapped(result.error, EXPORT);
        return { ok: true, data: result.data };
      }),

    deleteAccount: (token, deadline, records) =>
      call(async () => {
        const result = await api.me.account.delete(undefined, {
          ...as(token, deadline),
          query: records ? { records: "delete" } : {},
        });
        if (result.error) return mapped(result.error, ACCOUNT_DELETE);
        return { ok: true };
      }),

    deletionState: (token, deadline) =>
      call(async () => {
        const result = await api.me.account["deletion-request"].get(as(token, deadline));
        if (result.error) return mapped(result.error, DELETION_REQUEST);
        return { ok: true, state: result.data };
      }),

    requestDeletion: (token, deadline) =>
      call(async () => {
        const result = await api.me.account["deletion-request"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, DELETION_REQUEST);
        return { ok: true, request: result.data };
      }),

    cancelDeletion: (token, deadline) =>
      call(async () => {
        const result = await api.me.account["deletion-request"].delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, DELETION_REQUEST);
        return { ok: true };
      }),
  };
}
