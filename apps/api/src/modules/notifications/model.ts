// The notification routes' request and response schemas. The reason list is the domain's, so a new reason fails
// this schema's type until it is named here too.
import { t } from "elysia";
import { MAX_ACCOUNT_NAME } from "../../shared/identity/index.ts";
import { CURSOR, FILTERS, PAGE_LIMIT, REASONS } from "../../shared/notifications.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";

const reasons = [REASONS[0], ...REASONS.slice(1)] as [string, ...string[]];

export const NotificationEntry = closed({
  id: t.String({ format: "uuid" }),
  reason: t.UnionEnum(reasons),
  // A member an entry is about is named by handle or DID, either of which may be long.
  topic: t.Nullable(t.String({ minLength: 1, maxLength: MAX_ACCOUNT_NAME })),
  /** The member a follow or friend entry is about, to tell them by; absent for any other, and for an old entry. */
  member: t.Optional(t.String({ minLength: 1, maxLength: MAX_ACCOUNT_NAME })),
  /** That member's display name, only beside the handle they have now; anyone may choose any, so it is shown with it. */
  name: t.Optional(t.String({ minLength: 1 })),
  /** The community a community's entry is about, to open its page by; absent for any other, and for an old entry. */
  community: t.Optional(t.String({ minLength: 1, maxLength: MAX_ACCOUNT_NAME })),
  /** A plugin's notice's own text; null for every other reason. */
  text: t.Nullable(t.String({ minLength: 1, maxLength: 1400 })),
  /** The plugin a plugin's notice opens, and the place in its page; null for every other entry. */
  plugin: t.Nullable(t.String({ pattern: "^[a-z][a-z0-9-]{1,39}$" })),
  place: t.Nullable(t.String({ minLength: 1, maxLength: 200 })),
  sentAt: t.String({ format: "date-time" }),
  seen: t.Boolean(),
  /** Present when this browser asked for what the entry reports: it cannot dismiss it. */
  own: t.Optional(t.Literal(true)),
});

/** One page, newest first. `cursor` is present when older entries exist; send it back as `?cursor=` for the next page. */
export const NotificationList = closed({
  data: t.Array(NotificationEntry),
  count: t.Integer({ minimum: 0, maximum: 10 }),
  cursor: t.Optional(t.String({ pattern: CURSOR.source })),
  /** Present when entries wait unlisted because the caller's notification settings could not be read yet. */
  waiting: t.Optional(t.Literal(true)),
});

export const NotificationQuery = t.Object({
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: PAGE_LIMIT })),
  filter: t.Optional(t.UnionEnum([...FILTERS])),
  cursor: t.Optional(t.String({ pattern: CURSOR.source })),
});

const uuid = t.String({ format: "uuid" });

export const SeenBody = closed({ upTo: uuid });
/** Named ids, or every visible entry up to one id. The two shapes do not combine. */
export const DismissBody = t.Union([
  closed({ ids: t.Array(uuid, { minItems: 1, maxItems: PAGE_LIMIT }) }),
  closed({ upTo: uuid }),
]);

export const NotificationRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  422: Problem(422, ["invalid_request"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
