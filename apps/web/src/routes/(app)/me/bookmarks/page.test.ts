import { isHttpError } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const accounts = vi.hoisted(() => ({ bookmarks: vi.fn(), removeBookmark: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));

const KEY = "b".repeat(32);
const event = (url = "https://unset.test/me/bookmarks", body?: Record<string, string>) =>
  ({
    url: new URL(url),
    locals: { member: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: { delete: () => undefined, set: () => undefined },
    request: new Request(url, { method: "POST", body: new URLSearchParams(body ?? {}) }),
  }) as never;
const remove = actions.remove as NonNullable<(typeof actions)["remove"]>;

beforeEach(() => {
  accounts.bookmarks.mockReset();
  accounts.removeBookmark.mockReset();
});

test("lists the member's bookmarks and passes on a numeric cursor only", async () => {
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [], cursor: "30" });
  expect(await load(event())).toEqual({ bookmarks: [], cursor: null, next: "30", paged: false });
  expect(accounts.bookmarks).toHaveBeenCalledWith("t", {}, expect.anything());
  await load(event("https://unset.test/me/bookmarks?cursor=30"));
  expect(accounts.bookmarks).toHaveBeenLastCalledWith("t", { cursor: "30" }, expect.anything());
  await load(event("https://unset.test/me/bookmarks?cursor=x"));
  expect(accounts.bookmarks).toHaveBeenLastCalledWith("t", {}, expect.anything());
});

test("a list that cannot be read is an error page", async () => {
  accounts.bookmarks.mockResolvedValue({ ok: false, code: "bookmarks.unavailable" });
  const thrown = await Promise.resolve(load(event())).catch((cause: unknown) => cause);
  expect(isHttpError(thrown) && thrown.status).toBe(503);
});

test("removing one sends its key and says so; a bad key never reaches the API", async () => {
  accounts.removeBookmark.mockResolvedValue({ ok: true });
  expect(await remove(event(undefined, { key: KEY }))).toEqual({
    removed: "Removed from your bookmarks.",
  });
  expect(accounts.removeBookmark).toHaveBeenCalledWith("t", KEY, expect.anything());
  expect(await remove(event(undefined, { key: "../x" }))).toMatchObject({ status: 400 });
  expect(accounts.removeBookmark).toHaveBeenCalledTimes(1);
});
