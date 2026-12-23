// The trust route's response schema.
import { t } from "elysia";
import { closed } from "../../../shared/http/schema.ts";

const Allowance = closed({
  used: t.Nullable(t.Integer({ minimum: 0 })),
  limit: t.Integer({ minimum: 0 }),
});

export const TrustBody = t.Union([
  closed({ limited: t.Literal(false) }),
  closed({
    limited: t.Literal(true),
    reason: t.UnionEnum(["new", "reported", "moderator"]),
    liftsAt: t.Optional(t.String({ format: "date-time" })),
    waysNeeded: t.Integer({ minimum: 1 }),
    ways: closed({
      strongSignIn: t.Boolean(),
      networkHistory: t.Boolean(),
      friend: t.Boolean(),
      filledPage: t.Boolean(),
    }),
    today: closed({ follow: Allowance, friend: Allowance, upload: Allowance }),
  }),
]);
