import { expect, test } from "vitest";
import { filterOf, olderOf, returnTo } from "./query.ts";

const at = (query: string) => new URL(`https://unset.test/notifications?${query}`);
const CURSOR = "1796630400000000_0b0b0b0b-0000-4000-8000-000000000001";

test("a dismissal returns to the same filter and the same page of it", () => {
  expect(returnTo(at(`/dismiss&f=unread&older=${CURSOR}`))).toBe(`/notifications?f=unread&older=${CURSOR}`);
  expect(returnTo(at("/dismissSelected&f=security"))).toBe("/notifications?f=security");
});

test("an unknown filter, a page the API never gave and anything else are dropped", () => {
  expect(returnTo(at("/dismiss&f=evil&older=yesterday&n=x&u=2026-12-07T10:00:00.000Z"))).toBe("/notifications");
  expect([filterOf(at("f=evil")), filterOf(at("")), filterOf(at("f=people"))]).toEqual(["all", "all", "people"]);
  for (const older of ["", "javascript:alert(1)", `-${CURSOR}`, `${CURSOR}x`])
    expect(olderOf(at(`older=${older}`))).toBeNull();
});
