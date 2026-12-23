// The member's new-member limits (API GET /me/trust) for Settings › Account.
import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

const TRUST = {
  no_session: "login.session_ended",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  trust_unavailable: "service.unavailable",
  invalid_request: "service.unavailable",
  failed: "service.unavailable",
} as const satisfies Record<CodesOf<Api["me"]["trust"]["get"]>, ErrorCode>;

export function createTrust(client: BackendClient) {
  const { api, as } = client;
  return {
    /** The member's limits as a new member, looked at again now. */
    trust: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.trust.get(as(token, deadline)),
        TRUST,
        (data) => ({ trust: data }),
      ),
  };
}
