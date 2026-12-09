import { isRedirect } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { bookmarkAction, cardBookmarksOf } from "./bookmarks.ts";

const accounts = vi.hoisted(() => ({ addBookmark: vi.fn(), removeBookmark: vi.fn(), bookmarks: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));

const SUBJECT = "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.actor.page/self";
const event = (body: Record<string, string>, member?: { did: string; token: string }) =>
  ({
    request: new Request("https://unset.test/@bea", { method: "POST", body: new URLSearchParams(body) }),
    locals: { member, deadline: AbortSignal.timeout(5000) },
    cookies: { delete: () => undefined, set: () => undefined },
  }) as never;
const MEMBER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };

beforeEach(() => {
  accounts.addBookmark.mockReset();
  accounts.removeBookmark.mockReset();
});

test("a signed-out visitor is sent to sign in and nothing is saved", async () => {
  const thrown = await bookmarkAction(event({ subject: SUBJECT })).catch((cause: unknown) => cause);
  expect(isRedirect(thrown) && thrown.location).toMatch(/^\/login/);
  expect(accounts.addBookmark).not.toHaveBeenCalled();
});

test("saves without a key, removes with one, and passes a refusal on", async () => {
  accounts.addBookmark.mockResolvedValue({ ok: true, key: "k".repeat(32) });
  expect(await bookmarkAction(event({ subject: SUBJECT }, MEMBER))).toEqual({
    kind: "bookmark",
    subject: SUBJECT,
    bookmarked: "k".repeat(32),
  });
  accounts.removeBookmark.mockResolvedValue({ ok: true });
  expect(await bookmarkAction(event({ subject: SUBJECT, key: "k".repeat(32) }, MEMBER))).toEqual({
    kind: "bookmark",
    subject: SUBJECT,
    bookmarked: "",
  });
  accounts.addBookmark.mockResolvedValue({ ok: false, code: "bookmarks.full" });
  expect(await bookmarkAction(event({ subject: SUBJECT }, MEMBER))).toMatchObject({ status: 409 });
});

test("the cards saved from a page come back by card key, and none signed out or on failure", async () => {
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [{ rkey: "3lzy", key: "k".repeat(32) }] });
  const owner = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  expect(await cardBookmarksOf(MEMBER as never, owner, AbortSignal.timeout(5000))).toEqual({ "3lzy": "k".repeat(32) });
  expect(accounts.bookmarks).toHaveBeenCalledWith("t", { owner }, expect.anything());
  expect(await cardBookmarksOf(undefined, owner, AbortSignal.timeout(5000))).toBeNull();
  accounts.bookmarks.mockRejectedValue(new Error("down"));
  expect(await cardBookmarksOf(MEMBER as never, owner, AbortSignal.timeout(5000))).toBeNull();
});
