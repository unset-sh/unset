// The member's "Search and AI" choices, and the listing web builds robots.txt and the sitemap from. The choices are the
// caller's own settings, so both routes ask the authorizer for `update` on the caller's profile: reading them is no
// wider than changing them. The listing names only pages that are public and whose members opted in, which robots.txt
// and the sitemap then publish anyway, so it is public to call.
import { Elysia } from "elysia";
import { authz } from "../../server/authz.ts";
import type { Authorizer } from "../../domains/authz/index.ts";
import type { Discoverability } from "../../domains/profile/discoverability.ts";
import { ALWAYS, fieldProblem, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { SessionsPort } from "../session/service.ts";
import {
  DiscoverabilityBody,
  DiscoverabilityRefused,
  EditRefused,
  ListingBody,
  ListingQuery,
  ListingUnavailable,
} from "./model.ts";
import type { DiscoverabilityPort } from "./service.ts";

export type DiscoverabilityDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly discoverability: DiscoverabilityPort;
  readonly authorizer: Authorizer;
};

/** The choices as the body shows them: a text that is empty is left out. */
const shown = (value: Discoverability) => ({
  searchEngines: value.searchEngines,
  aiSearch: value.aiSearch,
  ...(value.title === "" ? {} : { title: value.title }),
  ...(value.description === "" ? {} : { description: value.description }),
});

export function discoverabilityRoutes({ sessions, discoverability, authorizer }: DiscoverabilityDeps) {
  return new Elysia({ name: "discoverability" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/discoverability",
      {
        authz: { resource: "profile", action: "update" },
        response: {
          200: DiscoverabilityBody,
          401: DiscoverabilityRefused[401],
          403: DiscoverabilityRefused[403],
          503: DiscoverabilityRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's Search and AI choices",
          description:
            "Whether search engines may list the caller's public page, whether the named AI search crawlers may " +
            "show it, and the optional title and description for search results. Both are off until the member " +
            "turns them on. They count only while the page is public; the stored choices are kept otherwise.",
          tags: ["discoverability"],
        },
      },
      async ({ session }) => shown(await discoverability.get(session.did)),
    )
    .put(
      "/me/discoverability",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: DiscoverabilityBody,
        response: {
          200: DiscoverabilityBody,
          401: DiscoverabilityRefused[401],
          403: DiscoverabilityRefused[403],
          503: DiscoverabilityRefused[503],
          ...ALWAYS,
          // After ALWAYS, so a named field refusal stays with the shared `invalid_request`.
          400: EditRefused,
        },
        detail: {
          summary: "Replace the caller's Search and AI choices",
          description:
            "Texts are trimmed; an absent or blank one is none. The title is at most 70 code points and the " +
            "description 200, one line of printable text each (`text_too_long`, `text_invalid`, with `field`). " +
            "All off and no texts deletes the stored choices. Turning either listing on first records the page's " +
            "current level with the authorizer, so the listing sees a public page as public; " +
            "`authorization_unavailable` saves nothing and means try again.",
          tags: ["discoverability"],
        },
      },
      async ({ session, body, status }) => {
        const result = await discoverability.save(session.did, body);
        if (result.ok) return shown(result.value);
        const { reason } = result;
        switch (reason) {
          case "field_refused":
            return status(400, fieldProblem(400, result.code, result.field));
          case "authorization_unavailable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .get(
      "/discoverable-profiles",
      {
        public: true,
        query: ListingQuery,
        response: { 200: ListingBody, 403: UNTRUSTED_ORIGIN, 503: ListingUnavailable, ...ALWAYS },
        detail: {
          summary: "The public pages members let search engines or AI search list",
          description:
            "`for=search-engines` for the sitemap, `for=ai-search` for robots.txt's per-page Allow lines. Only " +
            "members whose page anyone signed out may read (the authorizer's `read` for a visitor) and who turned " +
            "that listing on, in DID order, at most 50,000 and 10,000. `handle` is present only when it resolves " +
            "back to the DID; a member whose handle cannot be checked now is left out until it can. One capped " +
            "answer with no cursor: the files built from it are capped the same. `authorization_unavailable` when " +
            "any decision could not be had.",
          tags: ["discoverability"],
        },
      },
      async ({ query, status }) => {
        const result = await discoverability.listed(query.for);
        if (!result.ok) return status(503, problem(503, result.reason));
        return {
          data: result.members.map((member) =>
            member.handle === undefined ? { did: member.did } : { did: member.did, handle: member.handle },
          ),
        };
      },
    );
}
