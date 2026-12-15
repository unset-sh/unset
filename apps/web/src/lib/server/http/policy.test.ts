// policy.ts `limitFor`: which limit a request counts against.
import { describe, expect, test } from "vitest";
import { definePolicy, limitFor, type RoutePolicy } from "./policy.ts";
import { policyOf } from "./routes.ts";

const security = policyOf("/(app)/settings/security") as RoutePolicy;

const url = (search: string) => new URL(`https://unset.test/settings/security${search}`);

describe("limitFor", () => {
  test("a_named_action_takes_its_own_limit_and_other_posts_the_write_limit", () => {
    expect(limitFor("POST", url("?/codeCheck"), security)).toBe("codes");
    expect(limitFor("POST", url("?/confirmCodeSend"), security)).toBe("codes");
    expect(limitFor("POST", url("?/end"), security)).toBe("security");
    expect(limitFor("POST", url("?/rename"), security)).toBe("security");
    expect(limitFor("POST", url(""), security)).toBe("security");
    expect(limitFor("GET", url("?/codeCheck"), security)).toBe("default");
  });

  test("an_action_name_cannot_borrow_a_looser_limit_from_another_key", () => {
    expect(limitFor("POST", url("?x=/end&/codeCheck"), security)).toBe("codes");
    expect(limitFor("POST", url("?/toString"), security)).toBe("security");
    expect(limitFor("POST", url("?/__proto__"), security)).toBe("security");
  });

  test("a_route_without_action_limits_keeps_its_write_limit", () => {
    const plain = definePolicy({ group: "app", limit: "default", writeLimit: "profile" });
    expect(limitFor("POST", url("?/codeCheck"), plain)).toBe("profile");
    expect(limitFor("POST", url(""), definePolicy({ group: "app", limit: "default" }))).toBe("default");
  });
});
