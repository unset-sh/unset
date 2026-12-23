// The link preview route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../../shared/http/problem.ts";
import { closed } from "../../../shared/http/schema.ts";
import { ARTICLE_URI_LENGTH } from "./contracts.ts";

export const LinkPreviewBody = closed({
  uri: t.String({ minLength: 1, maxLength: ARTICLE_URI_LENGTH }),
});

/** What the page says about itself; a field it names nothing for is left out. The picture's bytes are base64. */
export const LinkPreviewAnswer = closed({
  title: t.Optional(t.String()),
  description: t.Optional(t.String()),
  publishedAt: t.Optional(t.String({ format: "date-time" })),
  picture: t.Optional(closed({ type: t.String(), data: t.String(), alt: t.Optional(t.String()) })),
});

export const LinkPreviewRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  502: Problem(502, ["link_unreadable"]),
  503: Problem(503, ["authorization_unavailable", "link_unavailable", "busy"]),
} as const;
