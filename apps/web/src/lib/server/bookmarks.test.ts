import { expect, test, vi } from "vitest";
import { savedFromPage } from "./bookmarks.ts";

const accounts = vi.hoisted(() => ({ bookmarks: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));

const OWNER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const VIEWER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" } as Parameters<typeof savedFromPage>[0];
const PAGE = { key: "p", kind: "page", subject: `at://${OWNER}/sh.unset.actor.page/self`, rkey: "self" };
const CARD = { key: "c", kind: "card", subject: `at://${OWNER}/sh.unset.card/3lzy2ji4nxx2k`, rkey: "3lzy2ji4nxx2k" };
const saved = (viewer = VIEWER) => savedFromPage(viewer, OWNER, AbortSignal.timeout(5000));

test("one read says whether the page is saved and which of its cards are", async () => {
  accounts.bookmarks.mockResolvedValueOnce({ ok: true, bookmarks: [CARD, PAGE] });
  expect(await saved()).toEqual({ page: "p", cards: { "3lzy2ji4nxx2k": "c" } });
  expect(accounts.bookmarks).toHaveBeenCalledTimes(1);
  accounts.bookmarks.mockResolvedValueOnce({ ok: true, bookmarks: [] });
  expect(await saved()).toEqual({ page: "", cards: {} });
});

test("bookmarks that cannot be read, and a visitor's, show no buttons", async () => {
  accounts.bookmarks.mockResolvedValueOnce({ ok: false, code: "bookmarks.unavailable" });
  expect(await saved()).toEqual({ page: null, cards: null });
  accounts.bookmarks.mockRejectedValueOnce(new Error("away"));
  expect(await saved()).toEqual({ page: null, cards: null });
  expect(await savedFromPage(undefined, OWNER, AbortSignal.timeout(5000))).toEqual({ page: null, cards: null });
});
