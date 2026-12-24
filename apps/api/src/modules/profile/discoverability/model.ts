// The discoverability routes' request and response schemas.
import { t } from "elysia";
import { DISCOVERABILITY_LIMITS } from "./discoverability.ts";
import { FieldProblem, Problem } from "../../../shared/http/problem.ts";
import { closed } from "../../../shared/http/schema.ts";

/**
 * The member's choices. A text that is absent has none. The domain counts code points and trims
 * (modules/profile/discoverability/discoverability.ts); a schema maxLength counts UTF-16 code units, so it is set at four times the
 * domain's limit, room for surrounding spaces and characters outside the Basic Multilingual Plane, and only bounds the
 * request.
 */
export const DiscoverabilityBody = closed({
  searchEngines: t.Boolean(),
  aiSearch: t.Boolean(),
  title: t.Optional(t.String({ maxLength: DISCOVERABILITY_LIMITS.title * 4 })),
  description: t.Optional(t.String({ maxLength: DISCOVERABILITY_LIMITS.description * 4 })),
});

export const DiscoverabilityRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
/** A text the domain refused, and `field` says which; or the body did not parse as JSON. */
export const EditRefused = t.Union([
  FieldProblem(400, ["text_invalid", "text_too_long"], ["title", "description"]),
  Problem(400, ["invalid_request", "content_refused"]),
]);

export const ListingQuery = closed({ for: t.UnionEnum(["search-engines", "ai-search"]) });
/**
 * The members whose public page may be listed, each by DID and, when it verifies both ways, the handle the page is
 * addressed by. Capped (modules/profile/discoverability/discoverability.ts LISTING_CAPS), so there is never a next page.
 */
export const ListingBody = closed({
  data: t.Array(
    closed({
      did: t.String({ minLength: 1, maxLength: 2048 }),
      handle: t.Optional(t.String({ minLength: 1, maxLength: 253 })),
    }),
    { maxItems: 50_000 },
  ),
});
