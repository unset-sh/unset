import { describe, expect, test } from "vitest";
import { TOKEN, deadline, over, problem } from "./accounts-test-fixtures.ts";

const SUBJECT = "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.actor.page/self";
const KEY = "a".repeat(32);

describe("backend bookmarks", () => {
  test("lists with the subject filter and cursor in the query, as the member", async () => {
    const entry = {
      key: KEY,
      subject: SUBJECT,
      kind: "page",
      did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      rkey: "self",
      createdAt: "",
    };
    const { accounts, seen } = over(200, { data: [entry], cursor: "30" });
    expect(await accounts.bookmarks(TOKEN, { subject: SUBJECT, cursor: "0" }, deadline())).toEqual({
      ok: true,
      bookmarks: [entry],
      cursor: "30",
    });
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/me/bookmarks");
    expect(url.searchParams.get("subject")).toBe(SUBJECT);
    expect(url.searchParams.get("cursor")).toBe("0");
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("saves with POST and removes by key with DELETE", async () => {
    const saved = over(200, { key: KEY, subject: SUBJECT, createdAt: "2026-12-09T00:00:00.000Z" });
    expect(await saved.accounts.addBookmark(TOKEN, SUBJECT, deadline())).toEqual({ ok: true, key: KEY });
    expect(saved.seen[0]).toMatchObject({ method: "POST", body: { subject: SUBJECT } });
    const removed = over(204);
    expect(await removed.accounts.removeBookmark(TOKEN, KEY, deadline())).toEqual({ ok: true });
    expect(removed.seen[0]).toMatchObject({
      url: `http://backend.internal:3000/me/bookmarks/${KEY}`,
      method: "DELETE",
    });
  });

  test("maps a full list, an ended grant and an unreachable PDS", async () => {
    expect(
      await over(409, problem(409, "bookmarks_full")).accounts.addBookmark(TOKEN, SUBJECT, deadline()),
    ).toMatchObject({
      ok: false,
      code: "bookmarks.full",
    });
    expect(await over(401, problem(401, "session_ended")).accounts.bookmarks(TOKEN, {}, deadline())).toMatchObject({
      ok: false,
      code: "login.session_ended",
    });
    expect(
      await over(503, problem(503, "pds_unreachable")).accounts.removeBookmark(TOKEN, KEY, deadline()),
    ).toMatchObject({ ok: false, code: "bookmarks.unavailable" });
  });
});
