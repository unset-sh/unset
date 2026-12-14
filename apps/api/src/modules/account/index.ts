// The caller's unset.sh account: a copy of what unset.sh keeps about them (domains/account/export.ts), and deleting it. The route asks the authorizer, then wraps Better Auth's `deleteUser`
// (src/adapters/auth/accounts.ts), whose `beforeDelete` erases what unset.sh keeps about the member
// (domains/account/erasure.ts). Their AT Protocol account and records stay on their sign-in server.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { MemberExport } from "../../domains/account/export.ts";
import type { PasskeysPort } from "../passkey/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import { DeleteRefused, ExportBody, ExportRefused } from "./model.ts";
import type { AccountsPort, ExportPort, MemberRecordsPort } from "./contracts.ts";

const iso = (at: Date | null) => (at === null ? null : at.toISOString());

const exportBody = (held: MemberExport) => ({
  account: {
    ...held.account,
    joinedAt: held.account.joinedAt.toISOString(),
    agreed: held.account.agreed === null ? null : { ...held.account.agreed, at: held.account.agreed.at.toISOString() },
    emailCheckedAt: iso(held.account.emailCheckedAt),
    securityEmail:
      held.account.securityEmail === null
        ? null
        : { ...held.account.securityEmail, verifiedAt: iso(held.account.securityEmail.verifiedAt) },
  },
  signIns: held.signIns.map((s) => ({
    ...s,
    signedInAt: s.signedInAt.toISOString(),
    lastActiveAt: s.lastActiveAt.toISOString(),
  })),
  passkeys: held.passkeys.map((p) => ({ ...p, createdAt: iso(p.createdAt) })),
  agentConsents: held.agentConsents.map((c) => ({
    ...c,
    scopes: [...c.scopes],
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  })),
  notifications: held.notifications.map((n) => ({ ...n, createdAt: n.createdAt.toISOString(), seenAt: iso(n.seenAt) })),
  searchAndAi:
    held.searchAndAi === null ? null : { ...held.searchAndAi, updatedAt: held.searchAndAi.updatedAt.toISOString() },
  newMemberLimits:
    held.newMemberLimits === null
      ? null
      : { ...held.newMemberLimits, liftsAt: held.newMemberLimits.liftsAt.toISOString() },
  chat:
    held.chat === null
      ? null
      : { ...held.chat, historyDeletedAt: iso(held.chat.historyDeletedAt), keyResetAt: iso(held.chat.keyResetAt) },
  communities: held.communities.map((c) => ({ ...c, since: c.since.toISOString() })),
  plugins: held.plugins.map((p) => ({
    name: p.name,
    installed: p.installed === null ? null : { enabled: p.installed.enabled, operations: [...p.installed.operations] },
    values: p.values,
  })),
  spaces: held.spaces.map((s) =>
    s.available ? { ...s, records: s.records.map((r) => ({ ...r })) } : { space: s.space, available: false as const },
  ),
  chatServer:
    held.chatServer === null || !held.chatServer.available
      ? held.chatServer
      : {
          ...held.chatServer,
          devices: held.chatServer.devices.map((d) => ({ ...d, lastSeenAt: iso(d.lastSeenAt) })),
        },
  sections: held.sections,
});

export type AccountDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly accounts: AccountsPort;
  readonly clearRecords: MemberRecordsPort;
  readonly passkeys: Pick<PasskeysPort, "gate" | "takeStepUp">;
  readonly authorizer: Authorizer;
  readonly exportOf: ExportPort;
};

export function accountRoutes({ sessions, accounts, clearRecords, passkeys, authorizer, exportOf }: AccountDeps) {
  return new Elysia({ name: "account" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/export",
      {
        authz: { resource: "account", action: "export" },
        response: {
          200: ExportBody,
          401: ExportRefused[401],
          403: ExportRefused[403],
          503: ExportRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Everything unset.sh keeps about the caller",
          description:
            "The caller's account, signed-in browsers with the address each signed in from (kept 30 days), " +
            "passkeys, notifications, Search and AI choices, new-member limits, chat account state, the communities " +
            "unset.sh acts in for them, and each plugin's installation and stored values. Never a token, secret or " +
            "key; records on the member's own PDS are in its own copy. Like the sessions list, it needs a session " +
            "from the last day (`sign_in_again`). A member with a way to confirm must also have used one in the last " +
            "five minutes, else `passkey_required`, and the request uses that confirmation up, so each download, a " +
            "retry after a failure too, needs a new one. A member with none needs a sign-in within the last ten " +
            "minutes instead, else `sign_in_again`. A store that does not answer fails the whole request, so no " +
            "partial copy is given.",
          tags: ["account"],
        },
      },
      async ({ request, session, status }) => {
        const gate = await passkeys.gate(request.headers);
        if (gate === "no_session") return status(401, problem(401, gate));
        if (gate !== null) return status(403, problem(403, gate));
        const taken = await passkeys.takeStepUp(request.headers);
        if (taken === "no_session") return status(401, problem(401, taken));
        if (taken !== null) return status(403, problem(403, taken));
        const held = await exportOf(session.did, request.headers);
        if (held === "no_session") return status(401, problem(401, held));
        if (held === "sign_in_again") return status(403, problem(403, held));
        return status(200, exportBody(held));
      },
    )
    .delete(
      "/me/account",
      {
        authz: { resource: "account", action: "delete" },
        query: t.Object({ records: t.Optional(t.Literal("delete")) }),
        response: {
          204: t.Undefined(),
          401: DeleteRefused[401],
          403: DeleteRefused[403],
          503: DeleteRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Delete the caller's unset.sh account",
          description:
            "Wraps Better Auth's `auth.api.deleteUser`. Before the user goes, unset.sh deactivates the member's chat " +
            "account, deletes the rows it keeps about them, revokes its AT Protocol grant (which ends every session) " +
            "and retracts what it told the authorizer. Their AT Protocol account and records stay on their sign-in " +
            "server. A member with a way to confirm must have used one in the last five minutes " +
            "(`POST /me/passkey-assertions` or " +
            "`POST /me/confirmations`), else `passkey_required`; the request uses that confirmation up, so any retry, " +
            "after `failed` or `records_failed` too, needs a new one. A member with none must have signed in within ten " +
            "minutes, else `sign_in_again`. A stolen session alone cannot delete the account. " +
            "With `records=delete`, every record Unset wrote on the member's PDS is deleted first, while the grant still " +
            "allows it; when that does not finish, nothing on unset.sh is deleted (`records_failed`). `failed`: a " +
            "step did not finish; trying again is safe, after signing in again if this session has ended.",
          tags: ["account"],
        },
      },
      async ({ request, query, session, status }) => {
        const gate = await passkeys.gate(request.headers);
        if (gate === "no_session") return status(401, problem(401, "no_session"));
        if (gate !== null) return status(403, problem(403, gate));
        const taken = await passkeys.takeStepUp(request.headers);
        if (taken === "no_session") return status(401, problem(401, taken));
        if (taken !== null) return status(403, problem(403, taken));
        if (query.records === "delete") {
          const cleared = await clearRecords(session.did);
          if (cleared === "session_ended") return status(401, problem(401, "no_session"));
          if (cleared === "failed") return status(503, problem(503, "records_failed"));
        }
        const outcome = await accounts.delete(request.headers);
        switch (outcome) {
          case "ok":
            return status(204, undefined);
          case "no_session":
            return status(401, problem(401, outcome));
          case "failed":
            return status(503, problem(503, outcome));
          default:
            return unreachable(outcome);
        }
      },
    );
}
