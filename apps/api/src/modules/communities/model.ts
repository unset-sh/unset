// The community routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

export const FoundBody = closed({
  /** A DNS label: the handle is it and the group host's handle domain. */
  name: t.String({ minLength: 1, maxLength: 63, pattern: "^[a-z0-9]([a-z0-9-]*[a-z0-9])?$" }),
  /** org.atgrp.internal.provisionGroup takes at most 64 graphemes. */
  displayName: t.String({ minLength: 1, maxLength: 640 }),
  description: t.Optional(t.String({ maxLength: 3000 })),
});
export const FoundedBody = closed({ did: t.String(), handle: t.String() });

export const FoundRefused = {
  400: Problem(400, ["invalid_request"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing", "not_allowed"]),
  409: Problem(409, ["handle_taken"]),
  503: Problem(503, ["authorization_unavailable", "host_unreachable", "communities_unavailable"]),
} as const;
