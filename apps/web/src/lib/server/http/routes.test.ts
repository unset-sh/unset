// Every route's access rule as it stood before the policies moved out of the route folders (route-access.json). The
// table must stay equal to it, so a move that changes any route's session, group, limit or body fails here.
import { describe, expect, test } from "vitest";
import expected from "./route-access.json" with { type: "json" };
import { policyOf, ROUTES } from "./routes.ts";

describe("route policy table", () => {
  test("gives every route the rule it had before the move", () => {
    expect(ROUTES).toStrictEqual(expected);
  });

  test("finds a route's rule by its route id", () => {
    expect(policyOf("/(app)/settings/security")).toStrictEqual(expected["/(app)/settings/security"]);
  });

  test("treats a request no route matches as a public page that reads the session", () => {
    expect(policyOf(null)).toStrictEqual({ group: "public", limit: "default", session: "optional" });
  });

  test("has no rule for a route id the table does not list", () => {
    expect(policyOf("/(app)/nowhere")).toBeUndefined();
  });

  test("a page that runs SvelteKit's client reads the session, so its data is refused to another member's window", () => {
    const open = Object.entries(ROUTES).filter(([, policy]) => policy.group === "app" && !("session" in policy));
    expect(open).toEqual([]);
  });
});
