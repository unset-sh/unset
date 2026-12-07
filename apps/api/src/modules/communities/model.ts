// The community routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

const Did = t.String({ minLength: 8, maxLength: 2048, pattern: "^did:[a-z]+:[A-Za-z0-9._:%-]+$" });
const Role = t.UnionEnum(["member", "moderator", "admin", "owner"]);

/** `handle` is the first label only; the domain adds the community domain. The domain checks both again. */
export const FoundBody = closed({
  name: t.String({ minLength: 1, maxLength: 256 }),
  handle: t.String({ minLength: 3, maxLength: 30 }),
});
export const Founded = closed({ did: Did, handle: t.String({ maxLength: 253 }) });
export const FoundRefused = {
  400: t.Union([Problem(400, ["name_invalid", "handle_invalid", "invalid_request"])]),
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin"]),
  409: Problem(409, ["handle_taken"]),
  503: Problem(503, ["communities_unavailable"]),
} as const;

export const CommunityParams = t.Object({ community: Did });
export const MemberParams = t.Object({ community: Did, member: Did });
export const Members = closed({ data: t.Array(closed({ did: Did, role: Role }), { maxItems: 1000 }) });
export const RoleBody = closed({ role: t.UnionEnum(["member", "moderator", "admin"]) });
export const MembersRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  503: Problem(503, ["communities_unavailable"]),
} as const;
export const ChangeRefused = {
  400: Problem(400, ["invalid_request"]),
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "not_member", "not_allowed", "owner_transfer"]),
  409: Problem(409, ["target_not_member"]),
  503: Problem(503, ["communities_unavailable"]),
} as const;

const Cid = t.String({ minLength: 8, maxLength: 128 });
const PageKey = t.String({ minLength: 1, maxLength: 64 });
const StoredPage = closed({ rkey: PageKey, cid: t.Union([Cid, t.Null()]), value: t.Unknown() });
export const Pages = closed({
  public: t.Array(StoredPage, { maxItems: 100 }),
  /** Null when the viewer is not a member the space host admits. */
  members: t.Union([t.Array(StoredPage, { maxItems: 100 }), t.Null()]),
});
export const PagesRefused = { 503: Problem(503, ["communities_unavailable"]) } as const;
export const PageParams = t.Object({ community: Did, store: t.UnionEnum(["public", "members"]), rkey: PageKey });
/** The page's cards as sh.unset.actor.page holds them; the domain validates the whole record against the lexicon. */
export const PageBody = closed({
  base: t.Union([Cid, t.Null()]),
  title: t.Optional(t.String({ maxLength: 200 })),
  position: t.Optional(t.Integer({ minimum: 0, maximum: 1000 })),
  cards: t.Array(t.Record(t.String(), t.Unknown()), { maxItems: 100 }),
});
export const PageDeleteQuery = t.Object({ base: Cid });
export const PageSaved = closed({ cid: t.Union([Cid, t.Null()]) });
export const PageRefused = {
  400: Problem(400, ["page_invalid", "invalid_request"]),
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  409: Problem(409, ["conflict"]),
  503: Problem(503, ["communities_unavailable"]),
} as const;

export const Summary = closed({ members: t.Integer({ minimum: 0 }) });
export const SummaryRefused = {
  404: Problem(404, ["not_found"]),
  503: Problem(503, ["communities_unavailable"]),
} as const;
