import { describe, expect, test } from "vitest";
import type { Accounts } from "../accounts/index.ts";
import { deadline, over, problem, respondWith, TOKEN } from "./accounts-test-fixtures.ts";

const searches = [
  {
    name: "web",
    run: (accounts: Accounts, signal: AbortSignal) => accounts.searchWeb(TOKEN, signal, "a&b c"),
    unavailable: "search.unavailable",
  },
  {
    name: "people",
    run: (accounts: Accounts, signal: AbortSignal) => accounts.searchPeople(TOKEN, signal, "Ada"),
    unavailable: "people.unavailable",
  },
];

describe("backend search", () => {
  test("web_search_forwards_the_query_bearer_and_deadline_without_a_cookie_or_body", async () => {
    const results = [{ title: "Bun", url: "https://bun.sh/", snippet: "A runtime" }];
    const { accounts, seen } = over(200, { data: results, partial: false });
    const signal = deadline();
    expect(await accounts.searchWeb(TOKEN, signal, "a&b c")).toEqual({ ok: true, results, partial: false });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/search/web?q=a%26b%20c&page=1&category=web",
      method: "GET",
    });
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test.each([
    [null, ""],
    ["Ada", "?q=Ada"],
  ])("people_search_preserves_query_%s_and_the_supplied_request_options", async (query, suffix) => {
    const results = [{ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "ada.test", displayName: "Ada" }];
    const { accounts, seen } = over(200, { data: results });
    const signal = deadline();
    expect(await accounts.searchPeople(TOKEN, signal, query)).toEqual({ ok: true, results });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: `http://backend.internal:3000/search/people${suffix}`, method: "GET" });
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("people_search_reports_an_ended_session", async () => {
    expect(await over(401, problem(401, "no_session")).accounts.searchPeople(TOKEN, deadline(), null)).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
  });

  test.each(searches)("$name_search_keeps_validation_and_provider_refusals", async ({ run, unavailable }) => {
    expect(await run(over(422, problem(422, "invalid_request")).accounts, deadline())).toEqual({
      ok: false,
      code: "http.bad_request",
    });
    expect(await run(over(500, problem(500, "failed")).accounts, deadline())).toEqual({
      ok: false,
      code: unavailable,
    });
  });

  test.each(searches)("$name_search_throws_when_the_transport_fails", async ({ run }) => {
    const { accounts } = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    });
    await expect(run(accounts, deadline())).rejects.toThrow("service.unavailable");
  });

  test("search_does_not_expose_an_unknown_backend_problem", async () => {
    await expect(over(503, problem(503, "made_up")).accounts.searchPeople(TOKEN, deadline(), null)).rejects.toThrow(
      "service.unavailable",
    );
  });
});
