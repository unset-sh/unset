import { describe, expect, test } from "vitest";
import { deadline, over, problem, TOKEN } from "./accounts-test-fixtures.ts";

const LIMITED = {
  limited: true,
  reason: "new",
  liftsAt: "2026-12-17T00:00:00.000Z",
  waysNeeded: 2,
  ways: { strongSignIn: true, networkHistory: false, friend: false, filledPage: false },
  today: { follow: { used: 3, limit: 20 }, friend: { used: null, limit: 10 }, upload: { used: 1, limit: 20 } },
};

describe("backend trust", () => {
  test("reads_the_members_limits_with_their_bearer", async () => {
    const { accounts, seen } = over(200, LIMITED);
    expect(await accounts.trust(TOKEN, deadline())).toEqual({ ok: true, trust: LIMITED });
    expect(seen[0]?.url).toBe("http://backend.internal:3000/me/trust");
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("maps_refusals_to_catalog_codes", async () => {
    expect(await over(401, problem(401, "no_session")).accounts.trust(TOKEN, deadline())).toMatchObject({
      ok: false,
      code: "login.session_ended",
    });
    expect(await over(503, problem(503, "trust_unavailable")).accounts.trust(TOKEN, deadline())).toMatchObject({
      ok: false,
      code: "service.unavailable",
    });
  });
});
