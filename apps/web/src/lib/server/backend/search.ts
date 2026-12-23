import type { SearchFilters } from "../../search.ts";
import type { SearchCategory } from "../../search.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { PeopleOrder } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped } from "./responses.ts";

type SearchCodes = CodesOf<Api["search"]["web"]["get"]>;
type PeopleCodes = CodesOf<Api["search"]["people"]["get"]>;

const SEARCH = {
  no_session: "login.session_ended",
  forbidden: "profile.forbidden",
  authorization_unavailable: "search.unavailable",
  search_unavailable: "search.unavailable",
  invalid_request: "http.bad_request",
  failed: "search.unavailable",
} as const satisfies Record<SearchCodes, ErrorCode>;
const PEOPLE = {
  search_unavailable: "people.unavailable",
  invalid_request: "http.bad_request",
  failed: "people.unavailable",
} as const satisfies Record<PeopleCodes, ErrorCode>;

export function createSearch(client: BackendClient) {
  const { api, as } = client;

  return {
    /** Up to 10 results from the wider web for `query` (1 to 256 characters). */
    searchWeb: (
      token: string,
      deadline: AbortSignal,
      query: string,
      page = 1,
      category: SearchCategory = "web",
      filters: Partial<SearchFilters> = {},
    ) =>
      call(async () => {
        const { engines, ...options } = filters;
        const result = await api.search.web.get({
          query: {
            q: query,
            page,
            category,
            ...options,
            ...(engines === undefined ? {} : { engines: engines.join(",") }),
          },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, SEARCH);
        return {
          ok: true as const,
          results: result.data.data,
          partial: result.data.partial,
        };
      }),

    searchCapabilities: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.search.capabilities.get(as(token, deadline)),
        SEARCH,
        (data) => data,
      ),

    searchMedia: (token: string, deadline: AbortSignal, path: string) =>
      call(async () => {
        const result = await api.search.media.get({ query: { path }, ...as(token, deadline) });
        if (result.error) return mapped(result.error, SEARCH);
        const contentType = new Headers(result.headers).get("x-image-content-type");
        if (
          !(result.data instanceof ArrayBuffer) ||
          contentType === null ||
          !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(contentType)
        )
          throw new AppError("service.unavailable");
        return { ok: true as const, bytes: result.data, contentType };
      }),

    /**
     * Up to 24 members whose handle, name or description holds `query`; null lists the latest profile edits. A visitor passes no
     * token. `next` is the page after `page`, while there is one.
     */
    searchPeople: (
      token: string | undefined,
      deadline: AbortSignal,
      query: string | null,
      page: number,
      order: PeopleOrder = "updated",
    ) =>
      call(async () => {
        const asked = {
          ...(query === null ? {} : { q: query }),
          ...(page > 1 ? { cursor: String(page) } : {}),
          ...(order === "updated" ? {} : { order }),
        };
        const result = await api.search.people.get(
          token === undefined
            ? { query: asked, fetch: { signal: deadline } }
            : { query: asked, ...as(token, deadline) },
        );
        if (result.error) return mapped(result.error, PEOPLE);
        const { data, cursor } = result.data;
        return { ok: true as const, results: data, next: cursor === undefined ? null : Number(cursor) };
      }),
  };
}
