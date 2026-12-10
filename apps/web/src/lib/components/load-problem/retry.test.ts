import { expect, test } from "vitest";
import { retryHref } from "./retry.ts";

test("keeps the page's query", () => {
  expect(retryHref(new URL("https://unset.test/explore?q=ada&page=2"))).toBe("/explore?q=ada&page=2");
});

test("drops a form action, which a plain GET can't repeat", () => {
  expect(retryHref(new URL("https://unset.test/plugins/hello?/settings"))).toBe("/plugins/hello");
  expect(retryHref(new URL("https://unset.test/communities/x?tab=members&/save"))).toBe("/communities/x?tab=members");
});
