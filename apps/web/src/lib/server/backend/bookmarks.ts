import type { ErrorCode } from "../../errors/index.ts";
import type { AccountWrites } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped } from "./responses.ts";

type BookmarkCodes = CodesOf<
  Api["me"]["bookmarks"]["get"] | Api["me"]["bookmarks"]["post"] | Api["me"]["bookmarks"][":key"]["delete"]
>;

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

export function createBookmarks(client: BackendClient) {
  const { api, as } = client;
  const writes: Pick<AccountWrites, "addBookmark" | "removeBookmark"> = {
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
  return {
    /**
     * The member's bookmarks, newest first, from `cursor` on; with `subject`, only the bookmark of that page or card; with
     * `owner`, every card saved from that DID's page.
     */
    bookmarks: (
      token: string,
      { subject, cursor, owner }: { readonly subject?: string; readonly cursor?: string; readonly owner?: string },
      deadline: AbortSignal,
    ) =>
      answer(
        () =>
          api.me.bookmarks.get({
            ...as(token, deadline),
            query: {
              ...(subject === undefined ? {} : { subject }),
              ...(cursor === undefined ? {} : { cursor }),
              ...(owner === undefined ? {} : { owner }),
            },
          }),
        BOOKMARKS,
        ({ data, cursor: next }) => ({ bookmarks: data, ...(next === undefined ? {} : { cursor: next }) }),
      ),
    ...writes,
  };
}
