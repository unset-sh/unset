// The web-search route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../shared/http/problem.ts";
import { closed, HandleNames } from "../../shared/http/schema.ts";
import {
  MAX_PEOPLE,
  MAX_QUERY,
  MAX_RESULTS,
  MAX_ENGINES_ASKED,
  MAX_SEARCH_ENGINES,
  MAX_SEARCH_ENGINE_NAME,
  SEARCH_CATEGORIES,
} from "./contracts.ts";

export const SearchCategory = t.UnionEnum(SEARCH_CATEGORIES);
export const SearchFreshness = t.Union([
  t.Literal("anytime"),
  t.Literal("day"),
  t.Literal("week"),
  t.Literal("month"),
  t.Literal("year"),
]);
export const SafeSearch = t.Union([t.Literal(0), t.Literal(1), t.Literal(2)]);
export const SearchLanguage = t.String({
  minLength: 2,
  maxLength: 35,
  pattern: "^(default|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$",
});
export const SearchEngine = closed({
  name: t.String({ minLength: 1, maxLength: 100 }),
  defaultEnabled: t.Boolean(),
  available: t.Boolean(),
  shortcut: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
  paging: t.Boolean(),
  categories: t.Array(SearchCategory, { maxItems: SEARCH_CATEGORIES.length }),
  languages: t.Array(SearchLanguage, { maxItems: 1000 }),
  language: t.Boolean(),
  freshness: t.Boolean(),
  safeSearch: t.Boolean(),
});
export const SearchCapabilities = closed({
  categories: t.Array(SearchCategory, { maxItems: SEARCH_CATEGORIES.length }),
  media: t.Boolean(),
  languages: t.Array(SearchLanguage, { maxItems: 1000 }),
  freshness: t.Array(SearchFreshness, { maxItems: 5 }),
  safeSearch: t.Array(SafeSearch, { maxItems: 3 }),
  defaultSafeSearch: SafeSearch,
  engines: t.Array(SearchEngine, { maxItems: MAX_SEARCH_ENGINES }),
});
export const SearchMediaQuery = t.Object({ path: t.String({ minLength: 1, maxLength: 8192 }) });
export const SearchMedia = t.ArrayBuffer();

export const WebSearchQuery = t.Object({
  engines: t.Optional(t.String({ minLength: 1, maxLength: MAX_ENGINES_ASKED * (MAX_SEARCH_ENGINE_NAME + 1) - 1 })),
  category: t.Optional(SearchCategory),
  language: t.Optional(SearchLanguage),
  freshness: t.Optional(SearchFreshness),
  safeSearch: t.Optional(SafeSearch),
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

/** `GET /search/people`, which anyone may ask. */
export const PeopleRefused = {
  403: Problem(403, ["untrusted_origin"]),
  503: Problem(503, ["search_unavailable"]),
} as const;
/** The searches for an active member only. */
export const SearchRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  503: Problem(503, ["authorization_unavailable", "search_unavailable"]),
} as const;

/** No `q` lists the latest profile edits. `cursor` is the page to read, as the previous answer named it. */
export const PeopleQuery = t.Object({
  q: t.Optional(t.String({ minLength: 1, maxLength: MAX_QUERY })),
  cursor: t.Optional(t.String({ pattern: "^[1-9][0-9]?$" })),
  order: t.Optional(t.Union([t.Literal("updated"), t.Literal("joined")])),
});

export const PersonResult = closed({
  did: t.String({ minLength: 1, maxLength: 2048 }),
  ...HandleNames,
  displayName: t.Optional(t.String({ maxLength: 640 })),
  description: t.Optional(t.String({ maxLength: 2560 })),
  avatar: t.Optional(t.String({ maxLength: 256 })),
});

export const PeopleResults = closed({
  data: t.Array(PersonResult, { maxItems: MAX_PEOPLE }),
  cursor: t.Optional(t.String({ pattern: "^[1-9][0-9]?$" })),
});
