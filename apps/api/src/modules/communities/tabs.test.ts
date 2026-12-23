import { describe, expect, test } from "bun:test";
import { readersOf, tabsReadBy } from "./tabs.ts";

describe("a community's tabs by role", () => {
  test("each tab is read by its role and every role above it", () => {
    expect(readersOf("public")).toEqual(["member", "admin"]);
    expect(readersOf("members")).toEqual(["member", "admin"]);
    expect(readersOf("admins")).toEqual(["admin"]);
  });

  test("a holder of roles reads the tabs their highest role reads, widest first", () => {
    expect(tabsReadBy([])).toEqual(["public"]);
    expect(tabsReadBy(["member"])).toEqual(["public", "members"]);
    expect(tabsReadBy(["admin"])).toEqual(["public", "members", "admins"]);
    expect(tabsReadBy(["member", "admin"])).toEqual(["public", "members", "admins"]);
  });

  test("a role the list does not name reads only Public", () => {
    expect(tabsReadBy(["owner"])).toEqual(["public"]);
  });
});
