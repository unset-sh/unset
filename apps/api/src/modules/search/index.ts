// Web search for a signed-in member. A session is all it needs: it reads nothing of anyone's, so there is no resource
// to ask the authorizer about. The query is never logged; it leaves the stack only through the provider.
import { Elysia } from "elysia";
import { ALWAYS, problem } from "../../server/problem.ts";
import type { SessionsPort } from "../session/service.ts";
import { SearchRefused, WebResults, WebSearchQuery } from "./model.ts";
import type { WebSearchPort } from "./service.ts";

export type SearchDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly searchWeb: WebSearchPort;
};

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const SEARCH_ACCESS = { "GET /search/web": "caller" } as const;

export function searchRoutes({ sessions, searchWeb }: SearchDeps) {
  return new Elysia({ name: "search" }).get(
    "/search/web",
    {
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
    async ({ request, query, status }) => {
      if ((await sessions.current(request.headers)) === null) return status(401, problem(401, "no_session"));
      const found = await searchWeb(query.q);
      if (!found.ok) return status(503, problem(503, "search_unavailable"));
      return { data: found.results.map((result) => ({ ...result })) };
    },
  );
}
