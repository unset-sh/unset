import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type SearchMethods = "searchWeb" | "searchCapabilities" | "searchMedia" | "searchPeople";

type SearchCodes = CodesOf<Api["search"]["web"]["get"]>;
type PeopleCodes = CodesOf<Api["search"]["people"]["get"]>;

const SEARCH = {
  no_session: "login.session_ended",
  search_unavailable: "search.unavailable",
  invalid_request: "http.bad_request",
  failed: "search.unavailable",
} as const satisfies Record<SearchCodes, ErrorCode>;
const PEOPLE = {
  search_unavailable: "people.unavailable",
  invalid_request: "http.bad_request",
  failed: "people.unavailable",
} as const satisfies Record<PeopleCodes, ErrorCode>;

export function createSearch(client: BackendClient): Pick<Accounts, SearchMethods> {
  const { api, as } = client;

  return {
    searchWeb: (token, deadline, query, page = 1, category = "web", filters = {}) =>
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
          ok: true,
          results: result.data.data,
          partial: result.data.partial,
        };
      }),

    searchCapabilities: (token, deadline) =>
      call(async () => {
        const result = await api.search.capabilities.get(as(token, deadline));
        if (result.error) return mapped(result.error, SEARCH);
        return { ok: true, ...result.data };
      }),

    searchMedia: (token, deadline, path) =>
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
        return { ok: true, bytes: result.data, contentType };
      }),

    searchPeople: (token, deadline, query, page, order = "updated") =>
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
        return { ok: true, results: data, next: cursor === undefined ? null : Number(cursor) };
      }),
  };
}
