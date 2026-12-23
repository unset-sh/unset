import { describe, expect, test } from "vitest";
import { TOKEN, deadline, over, problem } from "./accounts-test-fixtures.ts";

const SUBJECT = "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.actor.page/self";
const KEY = "3lzy2ji4nxx2k";
const RECORDS = [{ key: KEY, version: "bafyreia" }];

describe("backend bookmarks", () => {
  test("lists with the subject filter and cursor in the query, as the member", async () => {
    const entry = {
      key: KEY,
      subject: SUBJECT,
      kind: "page",
      did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      rkey: "self",
      createdAt: "",
      records: RECORDS,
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

  test("saves under the key it was given and answers its records, and removes those it was shown", async () => {
    const saved = over(200, {
      key: KEY,
      subject: SUBJECT,
      createdAt: "2026-12-09T00:00:00.000Z",
      records: RECORDS,
    });
    expect(await saved.accounts.addBookmark(TOKEN, { subject: SUBJECT, key: KEY }, deadline())).toEqual({
      ok: true,
      records: RECORDS,
    });
    expect(saved.seen[0]).toMatchObject({ method: "POST", body: { subject: SUBJECT, key: KEY } });
    const removed = over(204);
    expect(await removed.accounts.removeBookmark(TOKEN, RECORDS, deadline())).toEqual({ ok: true });
    expect(removed.seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/bookmarks/removals",
      method: "POST",
      body: { records: RECORDS },
    });
  });

  test("maps a full list, one changed meanwhile, an ended grant and an unreachable PDS", async () => {
    expect(
      await over(409, problem(409, "bookmarks_full")).accounts.addBookmark(
        TOKEN,
        { subject: SUBJECT, key: KEY },
        deadline(),
      ),
    ).toMatchObject({
      ok: false,
      code: "bookmarks.full",
    });
    expect(
      await over(409, problem(409, "bookmark_changed")).accounts.removeBookmark(TOKEN, RECORDS, deadline()),
    ).toMatchObject({ ok: false, code: "bookmarks.changed" });
    expect(await over(401, problem(401, "session_ended")).accounts.bookmarks(TOKEN, {}, deadline())).toMatchObject({
      ok: false,
      code: "login.session_ended",
    });
    expect(
      await over(503, problem(503, "pds_unreachable")).accounts.removeBookmark(TOKEN, RECORDS, deadline()),
    ).toMatchObject({ ok: false, code: "bookmarks.unavailable" });
  });
});
