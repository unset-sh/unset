// Communities are Atmosphere Groups on unset's group host (docs/protocol/community.md). The caller founds one for
// themselves: unset vouches for them to the host and keeps its grant on the new group.
import { Elysia } from "elysia";
import { type Did, isReservedName } from "../../domains/identity/index.ts";
import { authz, type AuthzDeps } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import type { CommunityDirectoryPort, FoundingPort } from "./contracts.ts";
import {
  CommunityBody,
  CommunityParams,
  CommunityRefused,
  DESCRIPTION_GRAPHEMES,
  DISPLAY_NAME_GRAPHEMES,
  FoundBody,
  FoundedBody,
  FoundRefused,
  graphemes,
} from "./model.ts";

export type CommunityDeps = AuthzDeps & {
  readonly found: FoundingPort;
  readonly communities: CommunityDirectoryPort;
  /** Unset's own accounts, which may found a community under a reserved name. Left out, none is. */
  readonly official?: (did: Did) => boolean;
};

export function communityRoutes({ sessions, authorizer, found, communities, official }: CommunityDeps) {
  return new Elysia({ name: "communities" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/communities/:actor",
      {
        // What the group host shows anyone who is not a member: its about record only while its meta space is public.
        public: true,
        params: CommunityParams,
        response: { ...ALWAYS, 200: CommunityBody, 404: CommunityRefused[404], 503: CommunityRefused[503] },
        detail: {
          summary: "A community as anyone sees it",
          description:
            "The group on unset's group host that `actor`, its handle or DID, names, as a caller who is not a member " +
            "sees it: its name and description while its meta space is public, else only its DID and handle. " +
            "`not_found` for a handle or DID that is no group of this host, or one switched off; " +
            "`communities_unavailable` when no group host is configured.",
          tags: ["communities"],
        },
      },
      async ({ params, status }) => {
        if (communities === undefined) return status(503, problem(503, "communities_unavailable"));
        const read = await communities(params.actor);
        if (read.ok) return read.community;
        return read.reason === "not_found"
          ? status(404, problem(404, "not_found"))
          : status(503, problem(503, "host_unreachable"));
      },
    )
    .post(
      "/communities",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: FoundBody,
        response: {
          ...ALWAYS,
          201: FoundedBody,
          400: FoundRefused[400],
          401: FoundRefused[401],
          403: FoundRefused[403],
          409: FoundRefused[409],
          502: FoundRefused[502],
          503: FoundRefused[503],
        },
        detail: {
          summary: "Found a community",
          description:
            "Creates a group on unset's group host with the caller as its founder, and keeps unset's grant on it. " +
            "A handle or name made only of names kept for Unset's own accounts is refused (`handle_taken`, `name_reserved`). " +
            "`communities_unavailable` when no group host is configured; `scope_missing` until a member signed in " +
            "before communities existed signs in again; `not_allowed` when the host refuses unset's admission.",
          tags: ["communities"],
        },
      },
      async ({ session, body, status }) => {
        if (found === undefined) return status(503, problem(503, "communities_unavailable"));
        const displayName = body.displayName.trim();
        const description = body.description?.trim();
        if (
          displayName === "" ||
          graphemes(displayName) > DISPLAY_NAME_GRAPHEMES ||
          (description !== undefined && graphemes(description) > DESCRIPTION_GRAPHEMES)
        )
          return status(400, problem(400, "invalid_request"));
        if (official?.(session.did) !== true) {
          if (isReservedName(body.name)) return status(409, problem(409, "handle_taken"));
          if (isReservedName(displayName)) return status(400, problem(400, "name_reserved"));
        }
        const made = await found(session.did, {
          name: body.name,
          displayName,
          ...(description ? { description } : {}),
        });
        if (made.ok) return status(201, { did: made.did, handle: made.handle });
        switch (made.failure) {
          case "handle_taken":
            return status(409, problem(409, "handle_taken"));
          case "not_allowed":
            return status(403, problem(403, "not_allowed"));
          case "scope_missing":
            return status(403, problem(403, "scope_missing"));
          case "session_ended":
            return status(401, problem(401, "session_ended"));
          case "invalid":
            return status(400, problem(400, "invalid_request"));
          case "failed":
            return status(502, problem(502, "failed"));
          case "incomplete":
            return status(502, problem(502, "incomplete"));
          default:
            return status(503, problem(503, "host_unreachable"));
        }
      },
    );
}
