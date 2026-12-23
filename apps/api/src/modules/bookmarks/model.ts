// The bookmark routes' request and response schemas.
import { t } from "elysia";
import { RECORD_LIMIT, TID } from "./service.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed, HandleNames } from "../../shared/http/schema.ts";

/** An address as saved; targets.ts says which can be. */
const Subject = t.String({ minLength: 8, maxLength: 2048 });

export const SaveBody = closed({ subject: Subject, key: t.String({ pattern: TID.source }) });
/** A record of the member's and the version they were shown; any key, as another app may have made it. */
const SeenRecord = closed({
  key: t.String({ pattern: "^[A-Za-z0-9._:~-]{1,512}$" }),
  version: t.String({ minLength: 1, maxLength: 256 }),
});
export const UnsaveBody = closed({ records: t.Array(SeenRecord, { minItems: 1, maxItems: RECORD_LIMIT }) });
export const ListQuery = t.Object({
  subject: t.Optional(Subject),
  /** Only this member's or community's page and the cards saved from it, all of them, with no cursor. */
  owner: t.Optional(t.String({ minLength: 8, maxLength: 2048, pattern: "^did:" })),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
  /** As the page before gave it. */
  cursor: t.Optional(t.String({ maxLength: 800, pattern: "^[A-Za-z0-9_-]+$" })),
});

const Owner = closed({
  /** A member's; a community's `handle` is the one its group host gives it. */
  ...HandleNames,
  displayName: t.Optional(t.String()),
  avatar: t.Optional(t.String()),
});
export const BookmarkBody = closed({
  key: t.String(),
  /**
   * A community's page is `community`; a card names its card by `rkey`; `record` is any other record and `link` a
   * website, both shown as a plain link; `other` is an address unset cannot open.
   */
  kind: t.UnionEnum(["page", "card", "community", "record", "link", "other"]),
  /** In a space its owner lets some people read. Not a promise that it is there, or that the caller may read it. */
  protected: t.Optional(t.Literal(true)),
  subject: t.String(),
  did: t.Optional(t.String()),
  rkey: t.Optional(t.String()),
  createdAt: t.String(),
  /** Every record of this address, for a removal to name. */
  records: t.Array(SeenRecord),
  /** Who holds a saved page or card; absent when they can no longer be found. */
  owner: t.Optional(Owner),
});
export const SavedBody = closed({
  key: t.String(),
  subject: t.String(),
  createdAt: t.String(),
  records: t.Array(SeenRecord),
});
export const ListBody = closed({
  data: t.Array(BookmarkBody, { maxItems: RECORD_LIMIT }),
  cursor: t.Optional(t.String()),
});

export const BookmarksRefused = {
  400: Problem(400, ["invalid_request"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  409: Problem(409, ["bookmarks_full", "bookmark_changed"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
