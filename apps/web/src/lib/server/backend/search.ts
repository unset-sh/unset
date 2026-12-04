import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type SearchMethods = "searchWeb" | "searchPeople";

type SearchCodes = CodesOf<Api["search"]["web"]["get"]>;
type PeopleCodes = CodesOf<Api["search"]["people"]["get"]>;

const SEARCH = {
  no_session: "login.session_ended",
  search_unavailable: "search.unavailable",
  invalid_request: "http.bad_request",
  failed: "search.unavailable",
} as const satisfies Record<SearchCodes, ErrorCode>;
const PEOPLE = {
  no_session: "login.session_ended",
  search_unavailable: "people.unavailable",
  invalid_request: "http.bad_request",
  failed: "people.unavailable",
} as const satisfies Record<PeopleCodes, ErrorCode>;

export function createSearch(client: BackendClient): Pick<Accounts, SearchMethods> {
  const { api, as } = client;

  return {
    searchWeb: (token, deadline, query) =>
      call(async () => {
        const result = await api.search.web.get({
          query: { q: query },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, SEARCH);
        return {
          ok: true,
          results: result.data.data.map((r) => ({
            title: r.title,
            url: r.url,
            snippet: r.snippet,
          })),
        };
      }),

    searchPeople: (token, deadline, query) =>
      call(async () => {
        const result = await api.search.people.get({
          query: query === null ? {} : { q: query },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, PEOPLE);
        return { ok: true, results: result.data.data };
      }),
  };
}
