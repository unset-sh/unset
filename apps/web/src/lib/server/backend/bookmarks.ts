import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type BookmarkCodes =
  | CodesOf<Api["me"]["bookmarks"]["get"]>
  | CodesOf<Api["me"]["bookmarks"]["post"]>
  | CodesOf<Api["me"]["bookmarks"][":key"]["delete"]>;

const BOOKMARKS = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  forbidden: "profile.forbidden",
  untrusted_origin: "profile.forbidden",
  invalid_request: "bookmarks.unavailable",
  bookmarks_full: "bookmarks.full",
  failed: "bookmarks.unavailable",
  pds_unreachable: "bookmarks.unavailable",
  authorization_unavailable: "bookmarks.unavailable",
} as const satisfies Record<BookmarkCodes, ErrorCode>;

export function createBookmarks(client: BackendClient): Pick<Accounts, "bookmarks" | "addBookmark" | "removeBookmark"> {
  const { api, as } = client;
  return {
    bookmarks: (token, { subject, cursor, owner }, deadline) =>
      call(async () => {
        const result = await api.me.bookmarks.get({
          ...as(token, deadline),
          query: {
            ...(subject === undefined ? {} : { subject }),
            ...(cursor === undefined ? {} : { cursor }),
            ...(owner === undefined ? {} : { owner }),
          },
        });
        if (result.error) return mapped(result.error, BOOKMARKS);
        const { data, cursor: next } = result.data;
        return { ok: true, bookmarks: data, ...(next === undefined ? {} : { cursor: next }) };
      }),

    addBookmark: (token, subject, deadline) =>
      call(async () => {
        const result = await api.me.bookmarks.post({ subject }, as(token, deadline));
        if (result.error) return mapped(result.error, BOOKMARKS);
        return { ok: true, key: result.data.key };
      }),

    removeBookmark: (token, key, deadline) =>
      call(async () => {
        const result = await api.me.bookmarks({ key }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, BOOKMARKS);
        return { ok: true };
      }),
  };
}
