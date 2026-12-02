// The web-search route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";
import { MAX_QUERY, MAX_RESULTS } from "./service.ts";

export const WebSearchQuery = t.Object({ q: t.String({ minLength: 1, maxLength: MAX_QUERY }) });

export const WebResult = closed({
  title: t.String({ maxLength: 200 }),
  url: t.String({ format: "uri", maxLength: 2048 }),
  snippet: t.String({ maxLength: 500 }),
});

export const WebResults = closed({ data: t.Array(WebResult, { maxItems: MAX_RESULTS }) });

export const SearchRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin"]),
  503: Problem(503, ["search_unavailable"]),
} as const;
