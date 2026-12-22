import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import {
  BOOKMARK_LIMIT,
  bookmarkKey,
  createBookmarks,
  PLUGIN_BOOKMARKS_PER_HOUR,
  parseRecord,
  parseSubject,
  type Subject,
  subjectUri,
} from "./service.ts";

/** A plugin whose permission stands when its write is made. */
const always = async () => true;

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

function subject(uri: string): Subject {
  const parsed = parseSubject(uri);
  if (parsed === null) throw new Error(`not a subject: ${uri}`);
  return parsed;
}

function world(pluginLimit?: () => Promise<boolean>) {
  const records = new Map<string, unknown>();
  let clock = 0;
  let down = false;
  let slow = 0;
  const ok = <T>(value: T) =>
    Promise.resolve(down ? { ok: false as const, failure: "pds_unreachable" as const } : { ok: true as const, value });
  const bookmarks = createBookmarks({
    own: {
      get: (did, c, r) => ok(records.has(`${did} ${c} ${r}`) ? { value: records.get(`${did} ${c} ${r}`) } : null),
      list: (did, c) =>
        ok(
          [...records]
            .filter(([k]) => k.startsWith(`${did} ${c} `))
            .map(([k, value]) => ({ rkey: k.split(" ")[2] as string, value })),
        ),
      put: async (did, c, r, v) => {
        await Bun.sleep(slow);
        return ok(records.set(`${did} ${c} ${r}`, v));
      },
      remove: (did, c, r) => ok(records.delete(`${did} ${c} ${r}`)),
    },
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(),
    ...(pluginLimit === undefined ? {} : { pluginLimit }),
  });
  return { records, bookmarks, fail: () => (down = true), slowWrites: (ms: number) => (slow = ms) };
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
  expect(listed.ok && listed.value.map((b) => b.subject?.kind)).toEqual(["card", "page"]);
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

test("a record that is neither a record address nor a place, or is both, is skipped", async () => {
  const { records, bookmarks } = world();
  const at = "2026-01-01T00:00:00Z";
  records.set(`${A} sh.unset.bookmark x`, { subject: "at://alice.test/x/y", createdAt: at });
  records.set(`${A} sh.unset.bookmark y`, { createdAt: at });
  records.set(`${A} sh.unset.bookmark z`, { subject: POST, place: { plugin: "notes", href: "a" }, createdAt: at });
  records.set(`${A} sh.unset.bookmark w`, { place: { plugin: "notes", href: "a b" }, createdAt: at });
  expect(await bookmarks.list(A)).toEqual({ ok: true, value: [] });
});

const POST = `at://${B}/app.bsky.feed.post/3lzy2ji4nxx2k`;

describe("parseRecord", () => {
  test("takes any record named with a DID, a page or card as such and any other as a record", () => {
    expect(parseRecord(POST)?.kind).toBe("record");
    expect(parseRecord(`at://${B}/sh.unset.card/3lzy2ji4nxx2k`)?.kind).toBe("card");
    expect(parseRecord("at://alice.test/app.bsky.feed.post/3l")).toBeNull();
    expect(parseRecord(`at://${B}/not-an-nsid/3l`)).toBeNull();
  });
});

describe("a plugin's bookmarks", () => {
  test("a record and a place are saved marked as the plugin's, and listed with the member's", async () => {
    const { records, bookmarks } = world();
    const post = await bookmarks.saveFor(A, "notes", { subject: POST }, always);
    const place = await bookmarks.saveFor(A, "notes", { href: "list?id=7" }, always);
    expect(post.ok && place.ok).toBe(true);
    const placeKey = await bookmarkKey("notes#list?id=7");
    expect(place).toEqual({ ok: true, value: { key: placeKey } });
    expect(records.get(`${A} sh.unset.bookmark ${placeKey}`)).toMatchObject({
      $type: "sh.unset.bookmark",
      place: { plugin: "notes", href: "list?id=7" },
      via: "notes",
    });
    const listed = await bookmarks.list(A);
    expect(listed.ok && listed.value.map((b) => [b.subject?.kind ?? b.place?.href, b.via])).toEqual([
      ["list?id=7", "notes"],
      ["record", "notes"],
    ]);
  });

  test("saving what the member already keeps answers its key and leaves it the member's", async () => {
    const { bookmarks } = world();
    const page = subject(subjectUri(B, "page", "self"));
    await bookmarks.add(A, page);
    expect(await bookmarks.saveFor(A, "notes", { subject: page.uri }, always)).toEqual({
      ok: true,
      value: { key: await bookmarkKey(page.uri) },
    });
    expect(await bookmarks.listFor(A, "notes")).toEqual({ ok: true, value: [] });
    expect(await bookmarks.removeFor(A, "notes", await bookmarkKey(page.uri), always)).toEqual({
      ok: false,
      failure: "not_found",
    });
    expect((await bookmarks.find(A, page)).ok && (await bookmarks.find(A, page))).toMatchObject({
      value: { subject: page },
    });
  });

  test("a plugin's save waits for the member's, and never takes over the bookmark they made", async () => {
    const { records, bookmarks, slowWrites } = world();
    slowWrites(20);
    const page = subject(subjectUri(B, "page", "self"));
    const saving = bookmarks.add(A, page);
    await Bun.sleep(1);
    const [mine, theirs] = await Promise.all([saving, bookmarks.saveFor(A, "notes", { subject: page.uri }, always)]);
    expect(mine.ok && theirs.ok).toBe(true);
    expect(records.get(`${A} sh.unset.bookmark ${await bookmarkKey(page.uri)}`)).not.toHaveProperty("via");
    expect(await bookmarks.listFor(A, "notes")).toEqual({ ok: true, value: [] });
  });

  test("a plugin lists and removes only its own", async () => {
    const { bookmarks } = world();
    const mine = await bookmarks.saveFor(A, "notes", { href: "a" }, always);
    const theirs = await bookmarks.saveFor(A, "other", { subject: POST }, always);
    const theirKey = theirs.ok ? theirs.value.key : "";
    const listed = await bookmarks.listFor(A, "notes");
    expect(listed.ok && listed.value.map((b) => b.key)).toEqual([mine.ok ? mine.value.key : ""]);
    expect(await bookmarks.removeFor(A, "notes", theirKey, always)).toEqual({ ok: false, failure: "not_found" });
    expect(await bookmarks.removeFor(A, "other", theirKey, always)).toEqual({ ok: true, value: undefined });
    expect(await bookmarks.removeFor(A, "other", theirKey, always)).toEqual({ ok: false, failure: "not_found" });
  });

  test("asks whether the plugin still may once its turn has come, and changes nothing when it may not", async () => {
    const { bookmarks } = world();
    const saved = await bookmarks.saveFor(A, "notes", { href: "a" }, always);
    const key = saved.ok ? saved.value.key : "";
    let may = true;
    const asked = async () => may;
    const removal = bookmarks.clearPlaces(A, "notes").then(() => (may = false));
    const late = bookmarks.saveFor(A, "notes", { href: "b" }, asked);
    await removal;
    expect(await late).toEqual({ ok: false, failure: "denied" });
    await bookmarks.saveFor(A, "notes", { href: "a" }, always);
    expect(await bookmarks.removeFor(A, "notes", key, asked)).toEqual({ ok: false, failure: "denied" });
    expect(await bookmarks.listFor(A, "notes")).toMatchObject({ ok: true, value: [{ key }] });
  });

  test("refuses a handle address and a bad href", async () => {
    const { bookmarks } = world();
    expect(await bookmarks.saveFor(A, "notes", { subject: "at://alice.test/app.bsky.feed.post/3l" }, always)).toEqual({
      ok: false,
      failure: "invalid",
    });
    expect(await bookmarks.saveFor(A, "notes", { href: "javascript:x()" }, always)).toEqual({
      ok: false,
      failure: "invalid",
    });
  });

  test(`stops at ${PLUGIN_BOOKMARKS_PER_HOUR} an hour from its own records, and at the limit Core counts`, async () => {
    const { bookmarks } = world();
    for (let i = 0; i < PLUGIN_BOOKMARKS_PER_HOUR; i++)
      expect((await bookmarks.saveFor(A, "notes", { href: `p${i}` }, always)).ok).toBe(true);
    expect(await bookmarks.saveFor(A, "notes", { href: "over" }, always)).toEqual({
      ok: false,
      failure: "rate_limited",
    });
    expect((await bookmarks.saveFor(A, "other", { href: "x" }, always)).ok).toBe(true);
    const counted = world(async () => false);
    expect(await counted.bookmarks.saveFor(A, "notes", { href: "a" }, always)).toEqual({
      ok: false,
      failure: "rate_limited",
    });
  });

  test("the shared limit of the member's bookmarks holds", async () => {
    const { records, bookmarks } = world();
    for (let i = 0; i < BOOKMARK_LIMIT; i++) records.set(`${A} sh.unset.bookmark k${i}`, {});
    expect(await bookmarks.saveFor(A, "notes", { href: "a" }, always)).toEqual({
      ok: false,
      failure: "bookmarks_full",
    });
  });

  test("an unreachable space is said, not taken for an empty one", async () => {
    const { bookmarks, fail } = world();
    fail();
    expect(await bookmarks.saveFor(A, "notes", { href: "a" }, always)).toEqual({
      ok: false,
      failure: "pds_unreachable",
    });
    expect(await bookmarks.listFor(A, "notes")).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(await bookmarks.clearPlaces(A, "notes")).toEqual({ ok: false, failure: "pds_unreachable" });
  });

  test("removing the plugin clears the places in its page and keeps the records it saved", async () => {
    const { bookmarks } = world();
    await bookmarks.saveFor(A, "notes", { href: "a" }, always);
    await bookmarks.saveFor(A, "notes", { subject: POST }, always);
    await bookmarks.saveFor(A, "other", { href: "b" }, always);
    expect(await bookmarks.clearPlaces(A, "notes")).toEqual({ ok: true, value: undefined });
    const left = await bookmarks.list(A);
    expect(left.ok && left.value.map((b) => b.subject?.uri ?? b.place?.plugin)).toEqual(["other", POST]);
  });
});

test(`stops at ${BOOKMARK_LIMIT}`, async () => {
  const { records, bookmarks } = world();
  for (let i = 0; i < BOOKMARK_LIMIT; i++) records.set(`${A} sh.unset.bookmark k${i}`, {});
  expect(await bookmarks.add(A, subject(subjectUri(B, "page", "self")))).toEqual({
    ok: false,
    failure: "bookmarks_full",
  });
});
