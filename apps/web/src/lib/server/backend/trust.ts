// The member's new-member limits (API GET /me/trust) for Settings › Account.
import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

const TRUST = {
  no_session: "login.session_ended",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  trust_unavailable: "service.unavailable",
  invalid_request: "service.unavailable",
  failed: "service.unavailable",
} as const satisfies Record<CodesOf<Api["me"]["trust"]["get"]>, ErrorCode>;

export function createTrust(client: BackendClient): Pick<Accounts, "trust"> {
  const { api, as } = client;
  return {
    trust: (token, deadline) =>
      call(async () => {
        const result = await api.me.trust.get(as(token, deadline));
        if (result.error) return mapped(result.error, TRUST);
        return { ok: true, trust: result.data };
      }),
  };
}
