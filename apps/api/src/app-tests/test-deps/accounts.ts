// Fakes for sign-in, accounts, passkeys, confirmations, agents, data export and deletion.
import type { AccountsPort } from "../../modules/account/contracts.ts";
import { confirmedClaim } from "../../modules/account/test-claim.ts";
import type { ConfirmationsPort } from "../../modules/security/confirmation/contracts.ts";
import type { PasskeysPort } from "../../modules/security/passkey/contracts.ts";
import type { SessionsPort } from "../../modules/session/contracts.ts";
import type { InternalApiDeps } from "../../app.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { unused } from "./unused.ts";

export type AccountOverrides = {
  sessions?: Partial<SessionsPort>;
  confirmations?: Partial<ConfirmationsPort>;
  accounts?: Partial<AccountsPort>;
  passkeys?: Partial<PasskeysPort>;
};

export const accountDefaults = {
  clearRecords: unused("clearRecords"),
  exportOf: unused("exportOf"),
  deletionRequests: {
    current: unused("deletionRequests.current"),
    request: unused("deletionRequests.request"),
    cancel: unused("deletionRequests.cancel"),
    deleteWith: unused("deletionRequests.deleteWith"),
    confirmed: () => Promise.resolve(confirmedClaim),
    tellDeleted: unused("deletionRequests.tellDeleted"),
  },
  agents: {
    oauth: unused("agents.oauth"),
    mcp: unused("agents.mcp"),
    describe: unused("agents.describe"),
    consent: unused("agents.consent"),
    list: unused("agents.list"),
    disconnect: unused("agents.disconnect"),
  },
} satisfies Partial<InternalApiDeps>;

export function accountDeps(overrides: AccountOverrides) {
  const sessions: SessionsPort = {
    start: unused("sessions.start"),
    create: unused("sessions.create"),
    reconnect: unused("sessions.reconnect"),
    complete: unused("sessions.complete"),
    current: unused("sessions.current"),
    // One user for each member, unless the test says who.
    viewer: async (headers) => {
      const session = await sessions.current(headers);
      return session === null ? null : asUser(session.did);
    },
    email: unused("sessions.email"),
    legal: unused("sessions.legal"),
    acceptLegal: unused("sessions.acceptLegal"),
    endSignIns: unused("sessions.endSignIns"),
    signOut: unused("sessions.signOut"),
    list: unused("sessions.list"),
    end: unused("sessions.end"),
    endOthers: unused("sessions.endOthers"),
    ...overrides.sessions,
  };
  const accounts: AccountsPort = {
    delete: unused("accounts.delete"),
    ...overrides.accounts,
  };
  const passkeys: PasskeysPort = {
    list: unused("passkeys.list"),
    stepUp: unused("passkeys.stepUp"),
    gate: unused("passkeys.gate"),
    takeStepUp: unused("passkeys.takeStepUp"),
    startAssertion: unused("passkeys.startAssertion"),
    finishAssertion: unused("passkeys.finishAssertion"),
    takeChatReset: unused("passkeys.takeChatReset"),
    startRegistration: unused("passkeys.startRegistration"),
    finishRegistration: unused("passkeys.finishRegistration"),
    rename: unused("passkeys.rename"),
    remove: unused("passkeys.remove"),
    ...overrides.passkeys,
  };
  const confirmations: ConfirmationsPort = {
    methods: unused("confirmations.methods"),
    startAuthenticator: unused("confirmations.startAuthenticator"),
    finishAuthenticator: unused("confirmations.finishAuthenticator"),
    removeAuthenticator: unused("confirmations.removeAuthenticator"),
    newBackupCodes: unused("confirmations.newBackupCodes"),
    startEmail: unused("confirmations.startEmail"),
    verifyEmail: unused("confirmations.verifyEmail"),
    removeEmail: unused("confirmations.removeEmail"),
    sendCode: unused("confirmations.sendCode"),
    confirm: unused("confirmations.confirm"),
    ...overrides.confirmations,
  };
  return { sessions, accounts, passkeys, confirmations };
}
