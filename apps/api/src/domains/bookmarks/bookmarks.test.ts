import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { BOOKMARK_LIMIT, bookmarkKey, createBookmarks, parseSubject, type Subject, subjectUri } from "./bookmarks.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

function subject(uri: string): Subject {
  const parsed = parseSubject(uri);
  if (parsed === null) throw new Error(`not a subject: ${uri}`);
  return parsed;
}

function world() {
  const records = new Map<string, unknown>();
  let clock = 0;
  const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  const bookmarks = createBookmarks({
    own: {
      get: (did, c, r) => ok(records.has(`${did} ${c} ${r}`) ? { value: records.get(`${did} ${c} ${r}`) } : null),
      list: (did, c) =>
        ok(
          [...records]
            .filter(([k]) => k.startsWith(`${did} ${c} `))
            .map(([k, value]) => ({ rkey: k.split(" ")[2] as string, value })),
        ),
      put: (did, c, r, v) => ok(records.set(`${did} ${c} ${r}`, v)),
      remove: (did, c, r) => ok(records.delete(`${did} ${c} ${r}`)),
    },
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(),
  });
  return { records, bookmarks };
}

describe("parseSubject", () => {
  test("accepts a page or a card named with a DID", () => {
    expect(parseSubject(`at://${B}/sh.unset.actor.page/self`)).toEqual({
      uri: `at://${B}/sh.unset.actor.page/self`,
      did: B,
      kind: "page",
      rkey: "self",
    });
    expect(parseSubject(`at://${B}/sh.unset.card/3lzy2ji4nxx2k`)?.kind).toBe("card");
  });

  test("refuses handles, other collections and bad keys", () => {
    expect(parseSubject("at://alice.test/sh.unset.actor.page/self")).toBeNull();
    expect(parseSubject(`at://${B}/app.bsky.feed.post/3lzy2ji4nxx2k`)).toBeNull();
    expect(parseSubject(`at://${B}/sh.unset.card/..`)).toBeNull();
    expect(parseSubject(`at://${B}/sh.unset.card/a/b`)).toBeNull();
    expect(parseSubject(`at://${B}`)).toBeNull();
  });
});

test("the key is the lexicon's: 32 base32 characters, the same for the same subject", async () => {
  const uri = subjectUri(B, "page", "self");
  const key = await bookmarkKey(uri);
  expect(key).toMatch(/^[a-z2-7]{32}$/);
  expect(await bookmarkKey(uri)).toBe(key);
  expect(await bookmarkKey(subjectUri(A, "page", "self"))).not.toBe(key);
});

test("saving twice keeps one bookmark, listed newest first, and removing it is repeatable", async () => {
  const { bookmarks } = world();
  const page = subject(subjectUri(B, "page", "self"));
  const card = subject(subjectUri(B, "card", "3lzy2ji4nxx2k"));
  const first = await bookmarks.add(A, page);
  const again = await bookmarks.add(A, page);
  expect(again).toEqual(first);
  await bookmarks.add(A, card);
  const listed = await bookmarks.list(A);
  expect(listed.ok && listed.value.map((b) => b.subject.kind)).toEqual(["card", "page"]);
  expect((await bookmarks.find(A, page)).ok).toBe(true);
  const key = first.ok ? first.value.key : "";
  expect((await bookmarks.remove(A, key)).ok).toBe(true);
  expect((await bookmarks.remove(A, key)).ok).toBe(true);
  expect(await bookmarks.find(A, page)).toEqual({ ok: true, value: null });
});

test("each member's bookmarks are their own", async () => {
  const { bookmarks } = world();
  const page = subject(subjectUri(B, "page", "self"));
  await bookmarks.add(A, page);
  expect(await bookmarks.list(B)).toEqual({ ok: true, value: [] });
  expect(await bookmarks.find(B, page)).toEqual({ ok: true, value: null });
  await bookmarks.remove(B, await bookmarkKey(page.uri));
  expect((await bookmarks.find(A, page)).ok && (await bookmarks.find(A, page))).toMatchObject({
    value: { subject: page },
  });
});

test("a record whose subject unset does not know is skipped", async () => {
  const { records, bookmarks } = world();
  records.set(`${A} sh.unset.bookmark x`, { subject: "at://alice.test/x/y", createdAt: "2026-01-01T00:00:00Z" });
  records.set(`${A} sh.unset.bookmark y`, { createdAt: "2026-01-01T00:00:00Z" });
  expect(await bookmarks.list(A)).toEqual({ ok: true, value: [] });
});

test(`stops at ${BOOKMARK_LIMIT}`, async () => {
  const { records, bookmarks } = world();
  for (let i = 0; i < BOOKMARK_LIMIT; i++) records.set(`${A} sh.unset.bookmark k${i}`, {});
  expect(await bookmarks.add(A, subject(subjectUri(B, "page", "self")))).toEqual({
    ok: false,
    failure: "bookmarks_full",
  });
});
