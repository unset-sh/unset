// The community routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../shared/http/problem.ts";
import { cardSchema } from "../../shared/http/card-schema.ts";
import { CidOrNew } from "../../shared/http/document-schema.ts";
import { closed, HandleNames, Layout } from "../../shared/http/schema.ts";
import { ROLE_TABS, TAB_NAMES } from "./tabs.ts";
import { LISTED_ANSWER } from "./contracts.ts";

const JoinPolicyField = t.UnionEnum(["open", "approval", "invite"]);

export const FoundBody = closed({
  /** A DNS label: the handle is it and the group host's handle domain. */
  name: t.String({
    minLength: 1,
    maxLength: 63,
    pattern: "^[a-z0-9]([a-z0-9-]*[a-z0-9])?$",
  }),
  /** At most 64 graphemes and 640 bytes; the domain counts the graphemes. */
  displayName: t.String({ minLength: 1, maxLength: 640 }),
  /** At most 300 graphemes and 3000 bytes. */
  description: t.Optional(t.String({ maxLength: 3000 })),
  /** How people join: at once, by asking an admin, or by invitation only. Open when left out. */
  joinPolicy: t.Optional(JoinPolicyField),
});

export const HandleDomainBody = closed({ domain: t.String() });

export const FoundedBody = closed({ did: t.String(), handle: t.String() });

export const FoundRefused = {
  400: Problem(400, ["invalid_request", "name_reserved", "content_refused"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing", "not_allowed", "new_member_limit"]),
  409: Problem(409, ["handle_taken"]),
  502: Problem(502, ["failed", "incomplete"]),
  503: Problem(503, ["authorization_unavailable", "host_unreachable", "communities_unavailable", "trust_unavailable"]),
} as const;

export const CommunityParams = t.Object({
  actor: t.String({ minLength: 3, maxLength: 2048 }),
});

export const CommunityBody = closed({
  did: t.String(),
  handle: t.String(),
  /** Absent when the community lets only its members read who it is. */
  about: t.Optional(
    closed({ displayName: t.String(), description: t.Optional(t.String()), avatar: t.Optional(t.String()) }),
  ),
});

export const CommunityListBody = closed({
  data: t.Array(
    closed({
      did: t.String(),
      handle: t.String(),
      displayName: t.String(),
      description: t.Optional(t.String()),
    }),
    { maxItems: LISTED_ANSWER },
  ),
});

export const CommunityListRefused = { 503: Problem(503, ["host_unreachable", "communities_unavailable"]) } as const;

export const CommunityRefused = {
  404: Problem(404, ["not_found"]),
  503: Problem(503, ["host_unreachable", "communities_unavailable"]),
} as const;

export const MyCommunitiesBody = closed({
  data: t.Array(
    closed({
      did: t.String(),
      handle: t.String(),
      displayName: t.Optional(t.String()),
    }),
  ),
  /** They are in more than the thousand listed. */
  more: t.Optional(t.Literal(true)),
});

export const MyCommunitiesRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["host_unreachable", "communities_unavailable"]),
} as const;

export const StandingBody = closed({
  did: t.String(),
  status: t.Union([t.Literal("member"), t.Literal("pending"), t.Literal("none")]),
  joinPolicy: t.Optional(t.Union([t.Literal("open"), t.Literal("approval"), t.Literal("invite")])),
  memberCount: t.Optional(t.Integer({ minimum: 0 })),
  admits: t.Boolean(),
  tabs: t.Array(t.UnionEnum(TAB_NAMES)),
  requests: t.Optional(
    t.Array(
      closed({
        did: t.String(),
        ...HandleNames,
        createdAt: t.String(),
        /** What they wrote with the request: each join form question with its answer. */
        message: t.Optional(t.String()),
      }),
      { maxItems: 100 },
    ),
  ),
  /** A hundred are listed, so older ones may wait behind them. */
  moreRequests: t.Optional(t.Literal(true)),
});

/** A change to a community's settings: how people join (org.atgrp.config). */
export const CommunitySettingsBody = closed({ joinPolicy: JoinPolicyField });

/** A community, and someone in it or asking to be. */
export const CommunityPersonParams = t.Object({
  actor: t.String({ minLength: 3, maxLength: 2048 }),
  did: t.String({ minLength: 1, maxLength: 2048 }),
});

export const StandingRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  404: Problem(404, ["not_found"]),
  409: Problem(409, ["join_closed", "last_admin"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "host_unreachable", "communities_unavailable"]),
} as const;
/** Another save of the tab may keep its turn too. */
export const TabSaveBusy = Problem(503, [
  "authorization_unavailable",
  "host_unreachable",
  "communities_unavailable",
  "busy",
]);

export const MembersQuery = t.Object({ cursor: t.Optional(t.String({ minLength: 1, maxLength: 2200 })) });

export const MembersBody = closed({
  data: t.Array(
    closed({
      did: t.String(),
      ...HandleNames,
      roles: t.Array(t.String()),
    }),
  ),
  cursor: t.Optional(t.String()),
});

export const ActivityQuery = t.Object({ cursor: t.Optional(t.String({ minLength: 1, maxLength: 2200 })) });

/** A community's Activity, newest first: who joined and, to whoever admits people, who asks to join. */
export const ActivityBody = closed({
  data: t.Array(
    closed({
      kind: t.Union([t.Literal("joined"), t.Literal("asked")]),
      did: t.String(),
      ...HandleNames,
      at: t.String(),
      message: t.Optional(t.String()),
    }),
    { maxItems: 50 },
  ),
  cursor: t.Optional(t.String()),
  /** Set when the host holds, or may hold, older joins or requests than these entries were made from. */
  limited: t.Optional(t.Literal(true)),
});

/** A community tab's cards, in page order, each with its layout there. Text is the document source, not HTML. */
export const TabBody = closed({
  cards: t.Array(cardSchema({ layout: t.Optional(Layout) }, { keepEmpty: false }), { maxItems: 100 }),
});

export const PublicTabRefused = {
  404: Problem(404, ["not_found"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["host_unreachable", "communities_unavailable"]),
} as const;

/** A community's avatar as its admins change it: its file's CID, and the version of the about record that holds it. */
export const CommunityAvatarRead = closed({ cid: t.String(), avatar: t.Optional(t.String()) });

/** The community's new avatar: a picture draft of the caller's (POST /me/images), chosen over the version `cid`. */
export const CommunityAvatarBody = closed({ draft: t.String({ format: "uuid" }), cid: CidOrNew });

/** The version an avatar is taken away from; one left out is a conflict. */
export const CommunityAvatarVersion = t.Object({ cid: t.Optional(CidOrNew) });

export const CommunityAvatarRefused = {
  404: Problem(404, ["image_draft_missing"]),
  409: Problem(409, ["conflict"]),
  429: Problem(429, ["image_limit"]),
  503: Problem(503, ["drafts_unavailable"]),
} as const;

/** A community tab's pictures, newest first, each by its image record, with its size in pixels, and the community's DID. */
export const TabPicturesBody = closed({
  did: t.String(),
  data: t.Array(
    closed({
      rkey: t.String(),
      cid: t.String(),
      width: t.Integer({ minimum: 1 }),
      height: t.Integer({ minimum: 1 }),
    }),
    { maxItems: 300 },
  ),
});

/** A community, and one of its card tabs. */
export const TabParams = t.Object({
  actor: t.String({ minLength: 3, maxLength: 2048 }),
  tab: t.UnionEnum(TAB_NAMES),
});

/** A community, and one of the card tabs only some of its roles read. */
export const RoleTabParams = t.Object({
  actor: t.String({ minLength: 3, maxLength: 2048 }),
  tab: t.UnionEnum(ROLE_TABS),
});

/** A community's join form: its rules and the questions people asking to join answer. The route checks the limits. */
export const JoinFormBody = closed({
  rules: t.Array(
    closed({
      title: t.String({ maxLength: 640 }),
      text: t.Optional(t.String({ maxLength: 5000 })),
    }),
    {
      maxItems: 20,
    },
  ),
  questions: t.Array(t.String({ maxLength: 1200 }), { maxItems: 20 }),
});

/** The join form's questions as the caller was shown them, and an answer to each in order, sent with a request to join. */
export const JoinBody = t.Optional(
  closed({
    questions: t.Array(t.String({ maxLength: 1200 }), { maxItems: 5 }),
    answers: t.Array(t.String({ maxLength: 2500 }), { maxItems: 5 }),
  }),
);

export const JoinRefused = {
  ...StandingRefused,
  400: Problem(400, ["invalid_request", "answers_needed", "content_refused"]),
  409: Problem(409, ["join_closed", "last_admin", "questions_changed"]),
} as const;
