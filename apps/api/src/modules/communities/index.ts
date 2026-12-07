// Founding a community and changing who is in it. Each route needs a session; who may act on which community is the
// domain's question (domains/community/community.ts): OpenFGA's copy of the roles, then the member list itself.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import type { Did } from "../../domains/identity/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { CommunitiesPort } from "./contracts.ts";
import {
  ChangeRefused,
  CommunityParams,
  Founded,
  FoundBody,
  FoundRefused,
  MemberParams,
  Members,
  MembersRefused,
  PageBody,
  PageDeleteQuery,
  PageParams,
  PageRefused,
  Pages,
  PagesRefused,
  PageSaved,
  RoleBody,
  Summary,
  SummaryRefused,
} from "./model.ts";

export type CommunityDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly communities: CommunitiesPort;
  readonly authorizer: Authorizer;
};

const UNAVAILABLE = problem(503, "communities_unavailable");
const PAGE_RESPONSE = {
  200: PageSaved,
  401: PageRefused[401],
  403: PageRefused[403],
  409: PageRefused[409],
  503: PageRefused[503],
  ...ALWAYS,
  400: PageRefused[400],
};
const CHANGE_RESPONSE = {
  204: t.Undefined(),
  401: ChangeRefused[401],
  403: ChangeRefused[403],
  409: ChangeRefused[409],
  503: ChangeRefused[503],
  ...ALWAYS,
  400: ChangeRefused[400],
};

export function communityRoutes({ sessions, communities, authorizer }: CommunityDeps) {
  const change = async (actor: Did, community: Did, member: Did, role: "member" | "moderator" | "admin" | null) =>
    communities === undefined
      ? { ok: false as const, code: "unavailable" as const }
      : communities.change(actor, community, member, role);
  return new Elysia({ name: "communities" })
    .use(authz({ sessions, authorizer }))
    .post(
      "/communities",
      {
        caller: true,
        parse: "json",
        body: FoundBody,
        response: {
          201: Founded,
          401: FoundRefused[401],
          403: FoundRefused[403],
          409: FoundRefused[409],
          503: FoundRefused[503],
          ...ALWAYS,
          400: FoundRefused[400],
        },
        detail: {
          summary: "Found a community",
          description:
            "Makes the community's own account on unset's community PDS, with its member space, the caller as its " +
            "owner and its profile named `name` (docs/protocol/community.md). `handle` is the first label: 3 to 30 " +
            "lowercase letters, digits and inner hyphens. `name_invalid`, `handle_invalid`, `handle_taken`; " +
            "`communities_unavailable`: no community PDS is configured, or it did not answer.",
          tags: ["communities"],
        },
      },
      async ({ session, body, status }) => {
        if (communities === undefined) return status(503, UNAVAILABLE);
        const result = await communities.found(session.did as Did, { name: body.name, label: body.handle });
        if (result.ok) return status(201, { did: result.did, handle: result.handle });
        switch (result.code) {
          case "unavailable":
            return status(503, UNAVAILABLE);
          case "handle_taken":
            return status(409, problem(409, result.code));
          default:
            return status(400, problem(400, result.code));
        }
      },
    )
    .get(
      "/communities/:community",
      {
        public: true,
        params: CommunityParams,
        response: { 200: Summary, 404: SummaryRefused[404], 503: SummaryRefused[503], ...ALWAYS },
        detail: {
          summary: "Whether an account is a community unset holds, and its member count",
          description:
            "For anyone: the count is shown on the community's public page. `not_found`: unset holds no community " +
            "with this DID (it may still be another account).",
          tags: ["communities"],
        },
      },
      async ({ params, status }) => {
        if (communities === undefined) return status(503, UNAVAILABLE);
        const result = await communities.summary(params.community as Did);
        if (result.ok) return { members: result.members };
        return result.code === "not_found" ? status(404, problem(404, result.code)) : status(503, UNAVAILABLE);
      },
    )
    .get(
      "/communities/:community/members",
      {
        caller: true,
        params: CommunityParams,
        response: {
          200: Members,
          401: MembersRefused[401],
          403: MembersRefused[403],
          503: MembersRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "A community's members and their roles",
          description:
            "For a member of the community only (`forbidden` otherwise), read from its member space as the truth. " +
            "A member with no role is `member`.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) => {
        if (communities === undefined) return status(503, UNAVAILABLE);
        const result = await communities.members(session.did as Did, params.community as Did);
        if (result.ok) return { data: result.members.map(({ did, role }) => ({ did, role })) };
        return result.code === "unavailable" ? status(503, UNAVAILABLE) : status(403, problem(403, result.code));
      },
    )
    .put(
      "/communities/:community/members/:member",
      {
        caller: true,
        parse: "json",
        params: MemberParams,
        body: RoleBody,
        response: CHANGE_RESPONSE,
        detail: {
          summary: "Admit a member, or change their role",
          description:
            "Admitting takes a moderator; giving a role takes a role above it, given to someone below oneself. " +
            "Ownership moves only by transfer (`owner_transfer`). `target_not_member`: admit them first. " +
            "`not_member`, `not_allowed`, `forbidden`: the caller may not.",
          tags: ["communities"],
        },
      },
      async ({ session, params, body, status }) => {
        const result = await change(session.did as Did, params.community as Did, params.member as Did, body.role);
        if (result.ok) return status(204, undefined);
        if (result.code === "unavailable") return status(503, UNAVAILABLE);
        if (result.code === "target_not_member") return status(409, problem(409, result.code));
        return status(403, problem(403, result.code));
      },
    )
    .delete(
      "/communities/:community/members/:member",
      {
        caller: true,
        params: MemberParams,
        response: CHANGE_RESPONSE,
        detail: {
          summary: "Remove a member, or leave",
          description:
            "Removes `member` from the community's member space, so its host refuses them at once. Leaving is the " +
            "caller removing themself; the owner cannot leave (`owner_transfer`).",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) => {
        const result = await change(session.did as Did, params.community as Did, params.member as Did, null);
        if (result.ok) return status(204, undefined);
        if (result.code === "unavailable") return status(503, UNAVAILABLE);
        if (result.code === "target_not_member") return status(409, problem(409, result.code));
        return status(403, problem(403, result.code));
      },
    )
    .get(
      "/communities/:community/pages",
      {
        public: true,
        params: CommunityParams,
        response: { 200: Pages, 503: PagesRefused[503], ...ALWAYS },
        detail: {
          summary: "A community's pages",
          description:
            "The public pages from the community's repo, for anyone, each with the version (`cid`) an edit names as " +
            "its base. For a signed-in member, also the members-only pages, read with the caller's own credential " +
            "from the member space: its host admits them or `members` is null.",
          tags: ["communities"],
        },
      },
      async ({ request, params, status }) => {
        if (communities === undefined) return status(503, UNAVAILABLE);
        const viewer = await sessions.current(request.headers);
        const result = await communities.pages(viewer === null ? null : (viewer.did as Did), params.community as Did);
        if (!result.ok) return status(503, UNAVAILABLE);
        return { public: [...result.public], members: result.members === null ? null : [...result.members] };
      },
    )
    .put(
      "/communities/:community/pages/:store/:rkey",
      {
        caller: true,
        parse: "json",
        params: PageParams,
        body: PageBody,
        response: PAGE_RESPONSE,
        detail: {
          summary: "Save a community page",
          description:
            "For an admin or the owner. `base` is the version the editor loaded, null for a new page; a save over a " +
            "newer one is `conflict`, and nothing is written. `self` is the Overview. `page_invalid`: a bad key, or " +
            "a page sh.unset.actor.page does not accept.",
          tags: ["communities"],
        },
      },
      async ({ session, params, body, status }) => {
        if (communities === undefined) return status(503, UNAVAILABLE);
        const result = await communities.savePage(
          session.did as Did,
          params.community as Did,
          { store: params.store, rkey: params.rkey, base: body.base },
          {
            cards: body.cards,
            ...(body.title === undefined ? {} : { title: body.title }),
            ...(body.position === undefined ? {} : { position: body.position }),
          },
        );
        if (result.ok) return { cid: result.cid };
        if (result.code === "unavailable") return status(503, UNAVAILABLE);
        if (result.code === "conflict") return status(409, problem(409, result.code));
        if (result.code === "page_invalid") return status(400, problem(400, result.code));
        return status(403, problem(403, result.code));
      },
    )
    .delete(
      "/communities/:community/pages/:store/:rkey",
      {
        caller: true,
        params: PageParams,
        query: PageDeleteQuery,
        response: PAGE_RESPONSE,
        detail: {
          summary: "Delete a community page",
          description:
            "For an admin or the owner, over the version `base` they loaded (`conflict` otherwise). The cards stay. " +
            "The public Overview cannot be deleted (`page_invalid`).",
          tags: ["communities"],
        },
      },
      async ({ session, params, query, status }) => {
        if (communities === undefined) return status(503, UNAVAILABLE);
        const result = await communities.savePage(
          session.did as Did,
          params.community as Did,
          { store: params.store, rkey: params.rkey, base: query.base },
          null,
        );
        if (result.ok) return { cid: null };
        if (result.code === "unavailable") return status(503, UNAVAILABLE);
        if (result.code === "conflict") return status(409, problem(409, result.code));
        if (result.code === "page_invalid") return status(400, problem(400, result.code));
        return status(403, problem(403, result.code));
      },
    );
}
