// Communities are Atmosphere Groups on unset's group host (docs/protocol/community.md). The caller founds one for
// themselves: unset vouches for them to the host and keeps its grant on the new group.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import type { FoundingPort } from "./contracts.ts";
import {
  DESCRIPTION_GRAPHEMES,
  DISPLAY_NAME_GRAPHEMES,
  FoundBody,
  FoundedBody,
  FoundRefused,
  graphemes,
} from "./model.ts";

export type CommunityDeps = AuthzDeps & { readonly found: FoundingPort };

export function communityRoutes({ sessions, authorizer, found }: CommunityDeps) {
  return new Elysia({ name: "communities" }).use(authz({ sessions, authorizer })).post(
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
