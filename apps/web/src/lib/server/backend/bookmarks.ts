import type { SeenRecord } from "../../bookmarks/subject.ts";
import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

type BookmarkCodes = CodesOf<
  Api["me"]["bookmarks"]["get"] | Api["me"]["bookmarks"]["post"] | Api["me"]["bookmarks"]["removals"]["post"]
>;

const BOOKMARKS = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  forbidden: "profile.forbidden",
  untrusted_origin: "profile.forbidden",
  invalid_request: "bookmarks.unavailable",
  bookmarks_full: "bookmarks.full",
  bookmark_changed: "bookmarks.changed",
  failed: "bookmarks.unavailable",
  pds_unreachable: "bookmarks.unavailable",
  authorization_unavailable: "bookmarks.unavailable",
} as const satisfies Record<BookmarkCodes, ErrorCode>;

export function createBookmarks(client: BackendClient) {
  const { api, as } = client;
  return {
    /**
     * The member's bookmarks, newest first, from `cursor` on; with `subject`, only the bookmark of that address; with
     * `owner`, that DID's page and every card saved from it.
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

    /** Bookmarks an address under the record key `key`, and answers its records; saving it again keeps the first. */
    addBookmark: (token: string, save: { readonly subject: string; readonly key: string }, deadline: AbortSignal) =>
      answer(
        () => api.me.bookmarks.post(save, as(token, deadline)),
        BOOKMARKS,
        ({ records }) => ({ records }),
      ),

    /** Removes the bookmark records the member was shown, each only if it is still that version. */
    removeBookmark: (token: string, records: readonly SeenRecord[], deadline: AbortSignal) =>
      answer(() => api.me.bookmarks.removals.post({ records: [...records] }, as(token, deadline)), BOOKMARKS),
  };
}
