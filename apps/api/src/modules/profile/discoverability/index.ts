// The member's "Search and AI" choices, and the listing web builds robots.txt and the sitemap from. A page is
// listed when the member's own repo says it is public and a visitor may read it.
import { Elysia } from "elysia";
import { authz } from "../../../shared/http/route-guards.ts";
import type { Authorizer } from "../../../shared/authz/index.ts";
import type { Discoverability } from "./discoverability.ts";
import { OPEN_SCREEN, saveScreened, type TextScreen, type Where } from "../../../shared/text-safety/screen.ts";
import { ALWAYS, fieldProblem, problem, UNTRUSTED_ORIGIN } from "../../../shared/http/problem.ts";
import type { SessionsPort } from "../../session/contracts.ts";
import { DiscoverabilityBody, DiscoverabilityRefused, EditRefused, ListingBody, ListingQuery } from "./model.ts";
import type { DiscoverabilityPort } from "./contracts.ts";

export type DiscoverabilityDeps = {
  readonly sessions: Pick<SessionsPort, "current" | "viewer">;
  readonly discoverability: DiscoverabilityPort;
  readonly authorizer: Authorizer;
  /** The automatic text checks on the title and description (shared/text-safety). Left out, nothing is checked. */
  readonly textScreens?: (where: Where) => TextScreen;
};

/** The choices as the body shows them: a text that is empty is left out. */
const shown = (value: Discoverability) => ({
  searchEngines: value.searchEngines,
  aiSearch: value.aiSearch,
  ...(value.title === "" ? {} : { title: value.title }),
  ...(value.description === "" ? {} : { description: value.description }),
});

export function plugin({
  sessions,
  discoverability,
  authorizer,
  textScreens = () => OPEN_SCREEN,
}: DiscoverabilityDeps) {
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
            "All off and no texts deletes the stored choices. " +
            "A text with an address on the known-abuse list is `content_refused`, with no field (shared/text-safety).",
          tags: ["discoverability"],
        },
      },
      async ({ request, body, status }) => {
        const who = await sessions.viewer(request.headers);
        if (who === null) return status(401, problem(401, "no_session"));
        const { title, description } = body;
        const result = await saveScreened(
          textScreens({ author: who.did, space: "the search title and description of the author's page" }),
          { collection: "discoverability", rkey: "self", record: { title, description } },
          () => discoverability.save(who, body),
        );
        if (result === "refused") return status(400, problem(400, "content_refused"));
        if (result.ok) return shown(result.value);
        return status(400, fieldProblem(400, result.code, result.field));
      },
    )
    .get(
      "/discoverable-profiles",
      {
        public: true,
        query: ListingQuery,
        response: { 200: ListingBody, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "The public pages members let search engines or AI search list",
          description:
            "`for=search-engines` for the sitemap, `for=ai-search` for robots.txt's per-page Allow lines. Only " +
            "members whose main page is public in their own repo and open to a signed-out visitor, and who " +
            "turned that listing on, in DID order, at most 50,000 and 10,000. `handle` is present only when it " +
            "resolves back to the DID; a member whose repo, handle or permission cannot be read now is left out until it can. " +
            "One capped answer with no cursor: the files built from it are capped the same.",
          tags: ["discoverability"],
        },
      },
      async ({ query }) => {
        const members = await discoverability.listed(query.for);
        return {
          data: members.map((member) =>
            member.handle === undefined ? { did: member.did } : { did: member.did, handle: member.handle },
          ),
        };
      },
    );
}
