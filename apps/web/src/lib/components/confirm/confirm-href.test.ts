import { expect, test } from "vitest";
import { confirmHref, withoutConfirm } from "./confirm-href.ts";

const url = new URL("https://unset.test/notifications?f=unread&u=2026-12-07T10%3A00%3A00.000Z");

test("the opener keeps the page's query and adds confirm", () => {
  expect(confirmHref(url, "dismiss-all")).toBe(
    "/notifications?f=unread&u=2026-12-07T10%3A00%3A00.000Z&confirm=dismiss-all",
  );
});

test("Cancel drops only confirm", () => {
  expect(withoutConfirm(new URL(confirmHref(url, "dismiss-all"), url))).toBe(
    "/notifications?f=unread&u=2026-12-07T10%3A00%3A00.000Z",
  );
  expect(withoutConfirm(new URL("https://unset.test/@ada?confirm=unfriend"))).toBe("/@ada");
});
