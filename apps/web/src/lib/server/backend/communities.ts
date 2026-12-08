import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

const COMMUNITY = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "community.sign_in_again",
  forbidden: "profile.forbidden",
  not_allowed: "community.not_allowed",
  handle_taken: "community.handle_taken",
  name_reserved: "community.name_reserved",
  invalid_request: "community.unavailable",
  failed: "community.unavailable",
  incomplete: "community.incomplete",
  host_unreachable: "community.unavailable",
  authorization_unavailable: "community.unavailable",
  communities_unavailable: "community.unavailable",
} as const satisfies Record<CodesOf<Api["communities"]["post"]>, ErrorCode>;

const READ = {
  not_found: "http.not_found",
  invalid_request: "http.not_found",
  failed: "service.unavailable",
  host_unreachable: "service.unavailable",
  communities_unavailable: "http.not_found",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["get"]>, ErrorCode>;

export function createCommunities(client: BackendClient): Pick<Accounts, "foundCommunity" | "community"> {
  const { api, as } = client;
  return {
    community: (actor, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).get({ fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, READ);
        return { ok: true, community: result.data };
      }),
    foundCommunity: (token, community, deadline) =>
      call(async () => {
        const result = await api.communities.post(community, as(token, deadline));
        if (result.error) return mapped(result.error, COMMUNITY);
        return { ok: true, did: result.data.did, handle: result.data.handle };
      }),
  };
}
