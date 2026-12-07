import { expect, test } from "vitest";
import { oldestUnseen, returnTo, sinceOf } from "./query.ts";

const at = (query: string) => new URL(`https://unset.test/notifications?${query}`);

test("a dismissal returns to the same filter and the visit's unread start", () => {
  expect(returnTo(at("/dismiss&f=unread&u=2026-12-07T10:00:00.000Z"))).toBe(
    "/notifications?f=unread&u=2026-12-07T10%3A00%3A00.000Z",
  );
});

test("an unknown filter, a bad time and anything else are dropped", () => {
  expect(returnTo(at("/dismiss&f=evil&u=yesterday&n=x"))).toBe("/notifications");
  expect(returnTo(at("/dismissAll&f=security"))).toBe("/notifications?f=security");
});

test("only an ISO time is a start", () => {
  expect(sinceOf("2026-12-07T10:00:00Z")).toBe("2026-12-07T10:00:00Z");
  expect(sinceOf("2026-13-45T99:00:00Z")).toBeNull();
  expect(sinceOf("javascript:alert(1)")).toBeNull();
  expect(sinceOf(null)).toBeNull();
});

test("the visit's unread start is the oldest entry not yet seen", () => {
  const entry = (sentAt: string, seen: boolean) => ({ sentAt, seen });
  expect(
    oldestUnseen([
      entry("2026-12-07T12:00:00.000Z", false),
      entry("2026-12-07T11:00:00.000Z", false),
      entry("2026-12-07T10:00:00.000Z", true),
    ]),
  ).toBe("2026-12-07T11:00:00.000Z");
  expect(oldestUnseen([entry("2026-12-07T10:00:00.000Z", true)])).toBeNull();
});
