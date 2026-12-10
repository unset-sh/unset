import { expect, test } from "vitest";
import { menuTarget } from "./menu-keys.ts";

test("arrow keys wrap round a menu's items and Home and End reach its ends", () => {
  const items = ["profile", "pictures", "settings", "sign out"];
  expect(menuTarget(items, "profile", "ArrowDown")).toBe("pictures");
  expect(menuTarget(items, "sign out", "ArrowDown")).toBe("profile");
  expect(menuTarget(items, "profile", "ArrowUp")).toBe("sign out");
  expect(menuTarget(items, null, "ArrowDown")).toBe("profile");
  expect(menuTarget(items, "settings", "Home")).toBe("profile");
  expect(menuTarget(items, "profile", "End")).toBe("sign out");
  expect(menuTarget(items, "profile", "Tab")).toBeUndefined();
  expect(menuTarget([], null, "ArrowDown")).toBeUndefined();
});
