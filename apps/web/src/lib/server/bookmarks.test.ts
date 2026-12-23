import { expect, test, vi } from "vitest";
import { pageBookmarksOf } from "./bookmarks.ts";

const accounts = vi.hoisted(() => ({ bookmarks: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));

const OWNER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const VIEWER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" } as Parameters<typeof pageBookmarksOf>[0];
const PAGE = `at://${OWNER}/sh.unset.actor.page/self`;
const CARD = `at://${OWNER}/sh.unset.card/3lzy2ji4nxx2k`;
const SHARED = `at:space/${OWNER}/sh.unset.space.friends/self/${OWNER}/sh.unset.card/3lzy2ji4nxx2m`;
const entry = (key: string, subject: string) => ({ key, subject, records: [{ key, version: `v${key}` }] });
const read = (subjects: readonly string[], key: string | null = null, viewer = VIEWER) =>
  pageBookmarksOf(viewer, OWNER, subjects, key, AbortSignal.timeout(5000));

test("one read says whether the page and each of its cards is saved, and names nothing the page does not show", async () => {
  accounts.bookmarks.mockResolvedValueOnce({ ok: true, bookmarks: [entry("p", PAGE), entry("s", SHARED)] });
  const found = await read([PAGE, CARD]);
  expect(found?.states).toEqual({
    [PAGE]: { saved: true, key: expect.any(String) as string, records: [{ key: "p", version: "vp" }] },
    [CARD]: { saved: false, key: expect.any(String) as string, records: [] },
  });
  expect(JSON.stringify(found)).not.toContain("at:space/");
  expect(accounts.bookmarks).toHaveBeenCalledTimes(1);
});

test("bookmarks that cannot be read, and a visitor's, show no buttons", async () => {
  accounts.bookmarks.mockResolvedValueOnce({ ok: false, code: "bookmarks.unavailable" });
  expect(await read([PAGE])).toBeNull();
  accounts.bookmarks.mockRejectedValueOnce(new Error("away"));
  expect(await read([PAGE])).toBeNull();
  expect(await read([PAGE], null, undefined)).toEqual(null);
});
