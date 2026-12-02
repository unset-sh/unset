// Web search for a signed-in member. A session is all it needs: it reads nothing of anyone's, so there is no resource
// to ask the authorizer about. The query is never logged; it leaves the stack only through the provider.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { SearchRefused, WebResults, WebSearchQuery } from "./model.ts";
import type { WebSearchPort } from "./service.ts";

export type SearchDeps = AuthzDeps & {
  readonly searchWeb: WebSearchPort;
};

export function searchRoutes({ sessions, searchWeb, authorizer }: SearchDeps) {
  return new Elysia({ name: "search" }).use(authz({ sessions, authorizer })).get(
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
  );
}
