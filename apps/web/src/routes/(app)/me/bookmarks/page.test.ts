import { isHttpError } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const accounts = vi.hoisted(() => ({ bookmarks: vi.fn(), removeBookmark: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));

const event = (url = "https://unset.test/me/bookmarks", body?: string[][]) =>
  ({
    url: new URL(url),
    locals: { member: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: { delete: () => undefined, set: () => undefined },
    request: new Request(url, { method: "POST", body: new URLSearchParams(body ?? []) }),
  }) as never;
const { remove } = actions;

beforeEach(() => {
  accounts.bookmarks.mockReset();
  accounts.removeBookmark.mockReset();
});

test("lists the member's bookmarks and passes on a cursor of the kind the API gives, and no other", async () => {
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [], cursor: "WyIyMDI2Il0" });
  expect(await load(event())).toEqual({ bookmarks: [], cursor: null, next: "WyIyMDI2Il0", paged: false });
  expect(accounts.bookmarks).toHaveBeenCalledWith("t", {}, expect.anything());
  await load(event("https://unset.test/me/bookmarks?cursor=WyIyMDI2Il0"));
  expect(accounts.bookmarks).toHaveBeenLastCalledWith("t", { cursor: "WyIyMDI2Il0" }, expect.anything());
  await load(event("https://unset.test/me/bookmarks?cursor=a%20b"));
  expect(accounts.bookmarks).toHaveBeenLastCalledWith("t", {}, expect.anything());
});

test("a list that cannot be read is an error page", async () => {
  accounts.bookmarks.mockResolvedValue({ ok: false, code: "bookmarks.unavailable" });
  const thrown = await Promise.resolve(load(event())).catch((cause: unknown) => cause);
  expect(isHttpError(thrown) && thrown.status).toBe(503);
});

test("removing one sends the records its row showed and says so; a form that names none never reaches the API", async () => {
  accounts.removeBookmark.mockResolvedValue({ ok: true });
  const sent = [
    ["record", "3lzy2ji4nxx2k bafyreia"],
    ["record", "another-app bafyreib"],
  ];
  expect(await remove(event(undefined, sent))).toEqual({ removed: "Removed from your bookmarks." });
  const records = [
    { key: "3lzy2ji4nxx2k", version: "bafyreia" },
    { key: "another-app", version: "bafyreib" },
  ];
  expect(accounts.removeBookmark).toHaveBeenCalledWith("t", records, expect.anything());
  for (const fields of [[["subject", "x"]], [["record", "no-version"]], [...sent, ["record", ""]]])
    expect(await remove(event(undefined, fields))).toMatchObject({ status: 400 });
  expect(accounts.removeBookmark).toHaveBeenCalledTimes(1);
});
