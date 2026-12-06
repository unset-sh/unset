// Web search and people search for a signed-in member. A session is all either needs: web search reads nothing of
// anyone's, and people search shows only profile basics, which are public on the network (domains/profile/people.ts),
// so there is no resource to ask the authorizer about. A query is never logged; web search's leaves the stack only
// through the provider, and people search's never leaves it.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { PeopleQuery, PeopleResults, SearchRefused, WebResults, WebSearchQuery } from "./model.ts";
import type { PeopleSearchPort, WebSearchPort } from "./contracts.ts";
import type { GraphPort } from "../graph/contracts.ts";

export type SearchDeps = AuthzDeps & {
  readonly searchWeb: WebSearchPort;
  readonly searchPeople: PeopleSearchPort;
  readonly graph: Pick<GraphPort, "hidden">;
};

export function searchRoutes({ sessions, searchWeb, searchPeople, graph, authorizer }: SearchDeps) {
  return new Elysia({ name: "search" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/search/web",
      {
        caller: true,
        query: WebSearchQuery,
        response: {
          200: WebResults,
          401: SearchRefused[401],
          403: SearchRefused[403],
          503: SearchRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Search the web",
          description:
            "Up to 10 results from the wider web for `q`, for a signed-in member. Each `url` is http or https. " +
            "`search_unavailable` when the search provider is off, down or too slow.",
          tags: ["search"],
        },
      },
      async ({ query, status }) => {
        const found = await searchWeb(query.q);
        if (!found.ok) return status(503, problem(503, "search_unavailable"));
        return { data: found.results.map((result) => ({ ...result })) };
      },
    )
    .get(
      "/search/people",
      {
        caller: true,
        query: PeopleQuery,
        response: {
          200: PeopleResults,
          401: SearchRefused[401],
          403: SearchRefused[403],
          503: SearchRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Find people on Unset",
          description:
            "Up to 24 members whose handle or display name holds `q`, handle prefixes first; without `q`, the " +
            "latest profile edits. Every active member with an unset profile, whatever their page's audience: only " +
            "the public name, description and avatar are shown. Drawn from the AppView's index of public records, " +
            "so a profile not indexed yet is missing. `avatar` is the chosen picture's CID. " +
            "People the caller blocked or muted are left out. `search_unavailable` when the index, or the caller's " +
            "blocks and mutes, cannot be read.",
          tags: ["search"],
        },
      },
      async ({ session, query, status }) => {
        const [people, hidden] = await Promise.all([
          searchPeople(query.q ?? null).catch(() => null),
          graph.hidden(session.did),
        ]);
        // Fails closed: without the caller's blocks, a blocked account could be shown.
        if (people === null || !hidden.ok) return status(503, problem(503, "search_unavailable"));
        const { blocked, muted } = hidden.value;
        return {
          data: people
            .filter((person) => !blocked.has(person.did) && !muted.has(person.did))
            .map((person) => ({ ...person })),
        };
      },
    );
}
