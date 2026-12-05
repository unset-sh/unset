// The web-search route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";
import { MAX_PEOPLE, MAX_QUERY, MAX_RESULTS } from "./service.ts";

export const SearchCategory = t.Union([t.Literal("web"), t.Literal("images"), t.Literal("videos"), t.Literal("news")]);
export const SearchCapabilities = closed({ categories: t.Array(SearchCategory, { maxItems: 4 }), media: t.Boolean() });
export const SearchMediaQuery = t.Object({ path: t.String({ minLength: 1, maxLength: 8192 }) });
export const SearchMedia = t.ArrayBuffer();

export const WebSearchQuery = t.Object({
  category: t.Optional(SearchCategory),
  q: t.String({ minLength: 1, maxLength: MAX_QUERY }),
  page: t.Optional(t.Numeric({ minimum: 1, maximum: 100, multipleOf: 1 })),
});

export const WebResult = closed({
  title: t.String({ maxLength: 200 }),
  url: t.String({ format: "uri", maxLength: 2048 }),
  snippet: t.String({ maxLength: 500 }),
  engines: t.Array(t.String({ minLength: 1, maxLength: 100 }), { maxItems: 50 }),
  author: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  publishedAt: t.Optional(t.String({ format: "date-time", maxLength: 30 })),
  imageUrl: t.Optional(t.String({ format: "uri", maxLength: 2048 })),
  thumbnailUrl: t.Optional(t.String({ format: "uri", maxLength: 2048 })),
  thumbnailProxy: t.Optional(t.String({ maxLength: 8192 })),
  previewProxy: t.Optional(t.String({ maxLength: 8192 })),
  width: t.Optional(t.Integer({ minimum: 1, maximum: 100000 })),
  height: t.Optional(t.Integer({ minimum: 1, maximum: 100000 })),
  format: t.Optional(t.String({ maxLength: 30 })),
  duration: t.Optional(t.String({ maxLength: 40 })),
});

export const WebResults = closed({ data: t.Array(WebResult, { maxItems: MAX_RESULTS }), partial: t.Boolean() });

export const SearchRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin"]),
  503: Problem(503, ["search_unavailable"]),
} as const;

/** No `q` lists the latest profile edits. */
export const PeopleQuery = t.Object({ q: t.Optional(t.String({ minLength: 1, maxLength: MAX_QUERY })) });

export const PersonResult = closed({
  did: t.String({ minLength: 1, maxLength: 2048 }),
  handle: t.Optional(t.String({ minLength: 1, maxLength: 253 })),
  displayName: t.Optional(t.String({ maxLength: 640 })),
  description: t.Optional(t.String({ maxLength: 2560 })),
  avatar: t.Optional(t.String({ maxLength: 256 })),
});

export const PeopleResults = closed({ data: t.Array(PersonResult, { maxItems: MAX_PEOPLE }) });
