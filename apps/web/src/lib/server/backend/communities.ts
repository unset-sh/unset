// Communities over the internal API (apps/api modules/communities): founding one, its member count, and its members
// and their roles for a member.
import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts, CommunityMember, CommunityRole } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type Route = Api["communities"];
type Codes =
  | CodesOf<Route["post"]>
  | CodesOf<Route[":community"]["get"]>
  | CodesOf<Route[":community"]["members"]["get"]>
  | CodesOf<Route[":community"]["members"][":member"]["put"]>
  | CodesOf<Route[":community"]["members"][":member"]["delete"]>;

const COMMUNITIES = {
  no_session: "login.session_ended",
  invalid_request: "http.bad_request",
  name_invalid: "communities.name_invalid",
  handle_invalid: "communities.handle_invalid",
  handle_taken: "communities.handle_taken",
  not_found: "http.not_found",
  forbidden: "communities.forbidden",
  not_member: "communities.forbidden",
  not_allowed: "communities.forbidden",
  owner_transfer: "communities.owner_transfer",
  target_not_member: "communities.forbidden",
  communities_unavailable: "communities.unavailable",
  failed: "communities.unavailable",
} as const satisfies Record<Codes, ErrorCode>;

type Methods = "foundCommunity" | "community" | "communityMembers" | "setCommunityMember";

export function createCommunities({ api, as }: BackendClient): Pick<Accounts, Methods> {
  return {
    foundCommunity: (token, name, handle, deadline) =>
      call(async () => {
        const result = await api.communities.post({ name, handle }, as(token, deadline));
        if (result.error) return mapped(result.error, COMMUNITIES);
        return { ok: true, did: result.data.did, handle: result.data.handle };
      }),
    community: (did, deadline) =>
      call(async () => {
        const result = await api.communities({ community: did }).get({ fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, COMMUNITIES);
        return { ok: true, members: result.data.members };
      }),
    communityMembers: (token, did, deadline) =>
      call(async () => {
        const result = await api.communities({ community: did }).members.get(as(token, deadline));
        if (result.error) return mapped(result.error, COMMUNITIES);
        return { ok: true, members: result.data.data.map((m): CommunityMember => ({ ...m })) };
      }),
    setCommunityMember: (token, did, member, role, deadline) =>
      call(async () => {
        const target = api.communities({ community: did }).members({ member });
        const result =
          role === null
            ? await target.delete(undefined, as(token, deadline))
            : await target.put({ role: role as Exclude<CommunityRole, "owner"> }, as(token, deadline));
        if (result.error) return mapped(result.error, COMMUNITIES);
        return { ok: true };
      }),
  };
}
