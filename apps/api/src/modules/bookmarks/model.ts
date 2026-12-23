// The bookmark routes' request and response schemas.
import { t } from "elysia";
import { BOOKMARK_LIMIT } from "./service.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed, HandleNames } from "../../shared/http/schema.ts";

/** at:// address of a page or card, written with the DID (packages/lexicons/lexicons/sh/unset/bookmark.json). */
const SubjectUri = t.String({ minLength: 8, maxLength: 2048, pattern: "^at://" });

export const SubjectBody = closed({ subject: SubjectUri });
export const KeyParams = t.Object({ key: t.String({ minLength: 32, maxLength: 32, pattern: "^[a-z2-7]{32}$" }) });
export const ListQuery = t.Object({
  subject: t.Optional(SubjectUri),
  /** Only the cards saved from this member's or community's page, all of them, with no cursor. */
  owner: t.Optional(t.String({ minLength: 8, maxLength: 2048, pattern: "^did:" })),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
  cursor: t.Optional(t.String({ maxLength: 8, pattern: "^[0-9]+$" })),
});

const Owner = closed({
  /** A member's; a community's `handle` is the one its group host gives it. */
  ...HandleNames,
  displayName: t.Optional(t.String()),
  avatar: t.Optional(t.String()),
});
const Plugin = closed({ name: t.String(), title: t.String() });
export const BookmarkBody = closed({
  key: t.String(),
  /**
   * A community's page is `community`; a card names its card by `rkey`; `record` is any other record, shown as a plain
   * link; `place` is a place in a plugin's page, with no subject.
   */
  kind: t.UnionEnum(["page", "card", "community", "record", "place"]),
  subject: t.Optional(t.String()),
  did: t.Optional(t.String()),
  rkey: t.Optional(t.String()),
  createdAt: t.String(),
  /** Who holds a saved page or card; absent when it can no longer be found. */
  owner: t.Optional(Owner),
  /** A place in the plugin's page, which opens with `href` as its location hash. */
  place: t.Optional(closed({ plugin: Plugin, href: t.String() })),
  /** The plugin that saved it; absent when the member did. */
  via: t.Optional(Plugin),
});
export const SavedBody = closed({ key: t.String(), subject: t.String(), createdAt: t.String() });
export const ListBody = closed({
  data: t.Array(BookmarkBody, { maxItems: BOOKMARK_LIMIT }),
  cursor: t.Optional(t.String()),
});

export const BookmarksRefused = {
  400: Problem(400, ["invalid_request"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  409: Problem(409, ["bookmarks_full"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
