// The caller's unset.sh account: deleting it. The route asks the authorizer, then wraps Better Auth's `deleteUser`
// (src/adapters/auth/accounts.ts), whose `beforeDelete` erases what unset.sh keeps about the member
// (domains/account/erasure.ts). Their AT Protocol account and records stay on their sign-in server.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { PasskeysPort } from "../passkey/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import { DeleteRefused } from "./model.ts";
import type { AccountsPort, MemberRecordsPort } from "./contracts.ts";

export type AccountDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly accounts: AccountsPort;
  readonly clearRecords: MemberRecordsPort;
  readonly passkeys: Pick<PasskeysPort, "gate">;
  readonly authorizer: Authorizer;
};

export function accountRoutes({ sessions, accounts, clearRecords, passkeys, authorizer }: AccountDeps) {
  return new Elysia({ name: "account" }).use(authz({ sessions, authorizer })).delete(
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
          "server. The session must have started within the last day, else `sign_in_again`. A member with a way to " +
          "confirm must also have used one in the last five minutes (`POST /me/passkey-assertions` or " +
          "`POST /me/confirmations`), else `passkey_required`; a member with none must have signed in within ten " +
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
        case "sign_in_again":
          return status(403, problem(403, outcome));
        case "failed":
          return status(503, problem(503, outcome));
        default:
          return unreachable(outcome);
      }
    },
  );
}
