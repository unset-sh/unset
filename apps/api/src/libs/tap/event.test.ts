import { describe, expect, test } from "bun:test";
import { sh } from "@unset-sh/lexicons";
import { MAX_MESSAGE_BYTES, parseEvent } from "./event.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp";
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };
const record = (fields: Record<string, unknown>) =>
  JSON.stringify({
    id: 7,
    type: "record",
    record: {
      live: true,
      did: DID,
      rev: "3n3pfgfshrz2d",
      collection: "sh.unset.card",
      rkey: "3n3nteahpxc2o",
      ...fields,
    },
  });

describe("a Tap message", () => {
  test("a create carries its record, CID and revision", () => {
    const parsed = parseEvent(record({ action: "create", cid: CID, record: CARD }));
    expect(parsed).toEqual({
      ok: true,
      event: {
        id: 7,
        type: "record",
        did: DID,
        collection: "sh.unset.card",
        rkey: "3n3nteahpxc2o",
        rev: "3n3pfgfshrz2d",
        write: { action: "create", cid: CID, value: CARD },
      },
    });
  });

  test.each([
    [true, undefined],
    [false, true],
    [undefined, true],
    ["true", true],
  ])("counts as seen being written only when Tap says so: live %s", (live, reread) => {
    const read = (card: object) => parseEvent(record({ action: "create", live, record: card, cid: CID }));
    const small = read(CARD);
    expect(small.ok && small.event.type === "record" ? small.event.reread : "refused").toBe(reread as true);
    // One too large to parse says it in its beginning; Tap writes nothing but true and false there.
    if (typeof live !== "boolean") return;
    const large = read({ ...CARD, pad: "x".repeat(MAX_MESSAGE_BYTES) });
    expect(large.ok ? undefined : large.instead).toMatchObject({ type: "record", ...(reread ? { reread } : {}) });
    expect(large.ok ? undefined : large.instead).not.toHaveProperty(reread ? "nothing" : "reread");
  });

  test("a delete needs no record", () => {
    expect(parseEvent(record({ action: "delete" }))).toMatchObject({
      ok: true,
      event: { write: { action: "delete" } },
    });
  });

  test("an identity carries the handle and whether the account is served", () => {
    const raw = JSON.stringify({
      id: 8,
      type: "identity",
      identity: { did: DID, handle: "tester-01.pds.local.unset.sh", is_active: false, status: "takendown" },
    });
    expect(parseEvent(raw)).toEqual({
      ok: true,
      event: {
        id: 8,
        type: "identity",
        did: DID,
        handle: "tester-01.pds.local.unset.sh",
        active: false,
        status: "takendown",
      },
    });
  });

  test("a record of another app, or whose $type is not its collection, is refused but can still be acked", () => {
    expect(parseEvent(record({ collection: "app.bsky.feed.post", action: "create", cid: CID, record: {} }))).toEqual({
      ok: false,
      id: 7,
      reason: "bad_record",
    });
    expect(parseEvent(record({ action: "create", cid: CID, record: { $type: "sh.unset.actor.page" } }))).toMatchObject({
      ok: false,
      id: 7,
      reason: "type_mismatch",
    });
  });

  const dropped = (collection: string) =>
    ({
      id: 7,
      type: "record",
      did: DID,
      collection,
      rkey: "3n3nteahpxc2o",
      rev: "3n3pfgfshrz2d",
      write: { action: "delete" },
    }) as const;

  test("a record that fails its lexicon, or of a collection with no lexicon, is refused and its old copy dropped", () => {
    const invalid = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code" } };
    expect(parseEvent(record({ action: "create", cid: CID, record: invalid }))).toEqual({
      ok: false,
      id: 7,
      reason: "lexicon",
      instead: dropped("sh.unset.card"),
    });
    const unknown = { $type: "sh.unset.unknown" };
    expect(parseEvent(record({ collection: "sh.unset.unknown", action: "update", cid: CID, record: unknown }))).toEqual(
      { ok: false, id: 7, reason: "lexicon", instead: dropped("sh.unset.unknown") },
    );
  });

  test("a valid record of a type meant for a space is refused like one with no lexicon", () => {
    const block = {
      $type: "sh.unset.graph.block",
      subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    expect(sh.unset.graph.block.$safeParse(block).success).toBe(true);
    expect(parseEvent(record({ collection: block.$type, action: "create", cid: CID, record: block }))).toEqual({
      ok: false,
      id: 7,
      reason: "lexicon",
      instead: dropped(block.$type),
    });
  });

  test("a declaration is held under its own name, and one under another name is not", () => {
    const declared = (collection: string) => {
      const value = { $type: collection, version: 1, inbox: `at:space/${DID}/sh.unset.space.inbox/self` };
      const parsed = parseEvent(record({ action: "create", collection, rkey: "self", cid: CID, record: value }));
      return parsed.ok && parsed.event.type === "record" ? parsed.event.write.action : parsed;
    };
    expect(declared("sh.unset.declaration")).toBe("create");
    expect(declared("sh.unset.graph.declaration")).not.toBe("create");
  });

  test("a main page that fails its lexicon is still stored as the repo holds it, so its visibility applies", () => {
    const page = { $type: "sh.unset.actor.page", visibility: "only-me", title: 123 };
    const event = record({ collection: "sh.unset.actor.page", rkey: "self", action: "update", cid: CID, record: page });
    expect(parseEvent(event)).toMatchObject({
      ok: false,
      reason: "lexicon",
      instead: { collection: "sh.unset.actor.page", rkey: "self", write: { action: "update", cid: CID, value: page } },
    });
  });

  test("a record nested too deep to handle loses its old copy, and a main page keeps its visibility", () => {
    const deep = JSON.parse("[".repeat(200) + "]".repeat(200)) as unknown;
    expect(parseEvent(record({ action: "update", cid: CID, record: { ...CARD, deep } }))).toEqual({
      ok: false,
      id: 7,
      reason: "too_deep",
      instead: dropped("sh.unset.card"),
    });
    const page = { $type: "sh.unset.actor.page", visibility: "only-me" };
    const event = { collection: "sh.unset.actor.page", rkey: "self", action: "update", cid: CID };
    expect(parseEvent(record({ ...event, record: { ...page, deep } }))).toEqual({
      ok: false,
      id: 7,
      reason: "too_deep",
      instead: {
        ...dropped("sh.unset.actor.page"),
        rkey: "self",
        write: { action: "update", cid: CID, value: page },
      },
    });
  });

  test("what is nested too deep is never parsed, so a page whose deep part is broken still keeps its visibility", () => {
    const page = { $type: "sh.unset.actor.page", visibility: "only-me" };
    const event = { collection: "sh.unset.actor.page", rkey: "self", action: "update", cid: CID };
    const raw = record({ ...event, record: { note: 'a "quoted" ]} \\', deep: "DEEP", ...page } });
    const broken = raw.replace('"DEEP"', `{"a":${"[".repeat(200)}"]\\"", no JSON${"]".repeat(200)}}`);
    expect(parseEvent(broken)).toEqual({
      ok: false,
      id: 7,
      reason: "too_deep",
      instead: {
        ...dropped("sh.unset.actor.page"),
        rkey: "self",
        write: { action: "update", cid: CID, value: { note: 'a "quoted" ]} \\', ...page } },
      },
    });
  });

  test.each([
    ["is no text, beside text nobody can store", { visibility: { everyone: true }, note: "a\0b" }, { visibility: "" }],
    ["is text nobody can store", { visibility: "only-me\0" }, { visibility: "" }],
    ["is null, beside text nobody can store", { visibility: null, note: "a\0b" }, { visibility: "" }],
    ["is no text, beside what is nested too deep", { visibility: [[1]], deep: "DEEP" }, { visibility: "" }],
    ["is not there", { note: "a\0b" }, {}],
  ])("a page whose visibility %s is not kept as one that names none", (_what, fields, kept) => {
    const page = { $type: "sh.unset.actor.page" };
    const event = { collection: "sh.unset.actor.page", rkey: "self", action: "update", cid: CID };
    const raw = record({ ...event, record: { ...page, ...fields } });
    const read = parseEvent(raw.replace('"DEEP"', `${"[".repeat(200)}${"]".repeat(200)}`));
    expect(read).toMatchObject({ ok: false, instead: { rkey: "self" } });
    expect("instead" in read && read.instead?.type === "record" && read.instead.write).toEqual({
      action: "update",
      cid: CID,
      value: { ...page, ...kept },
    });
  });

  test("a record with a malformed blob link is refused as lexicon", () => {
    const image = {
      $type: "sh.unset.embed.image",
      image: { $type: "blob", ref: { $link: "not-a-cid" }, mimeType: "image/webp", size: 10 },
      aspectRatio: { width: 1, height: 1 },
      createdAt: "2026-12-14T00:00:00.000Z",
    };
    const event = record({ collection: "sh.unset.embed.image", action: "create", cid: CID, record: image });
    expect(parseEvent(event)).toEqual({
      ok: false,
      id: 7,
      reason: "lexicon",
      instead: dropped("sh.unset.embed.image"),
    });
  });

  test("a message over MAX_MESSAGE_BYTES is refused before it is parsed", () => {
    const big = record({ action: "create", cid: CID, record: { ...CARD, pad: "x".repeat(MAX_MESSAGE_BYTES) } });
    expect(parseEvent(big)).toMatchObject({ ok: false, id: 7, reason: "too_large" });
    const wide = JSON.stringify({ type: "record", id: 7, pad: "é".repeat(MAX_MESSAGE_BYTES / 2) });
    expect(parseEvent(wide)).toEqual({ ok: false, reason: "too_large" });
  });

  // Tap's own order of fields (indigo cmd/tap/types.go at 4f47add4, RecordEvt): the record and its CID come last.
  const PAD = "x".repeat(MAX_MESSAGE_BYTES);
  const PAGE = { collection: "sh.unset.actor.page", rkey: "self" };
  test.each([
    ["of another type", "type_mismatch", { cid: CID, record: { $type: "sh.unset.actor.page" } }],
    ["whose CID is none", "bad_write", { cid: "x", record: CARD }],
    ["Tap could not read", "bad_write", { cid: CID }],
    ["too large to parse", "too_large", { record: { ...CARD, pad: PAD }, cid: CID }],
  ])("a card's write %s drops the earlier copy", (_, reason, fields) => {
    expect(parseEvent(record({ action: "update", ...fields }))).toEqual({
      ok: false,
      id: 7,
      reason,
      instead: dropped("sh.unset.card"),
    });
  });

  test("a main page of another type is kept as written, so its visibility applies", () => {
    const value = { $type: "sh.unset.card", visibility: "only-me" };
    expect(parseEvent(record({ ...PAGE, action: "update", cid: CID, record: value }))).toMatchObject({
      reason: "type_mismatch",
      instead: { ...PAGE, write: { action: "update", cid: CID, value } },
    });
  });

  test.each([
    ["whose CID is none", "bad_write", { cid: "x", record: { visibility: "everyone" } }],
    ["Tap could not read", "bad_write", { cid: CID }],
    ["too large to parse", "too_large", { record: { visibility: "everyone", pad: PAD }, cid: CID }],
  ])("a main page %s is the owner's alone until it can be read", (_, reason, fields) => {
    expect(parseEvent(record({ ...PAGE, action: "update", ...fields }))).toMatchObject({
      reason,
      instead: { ...PAGE, rev: "3n3pfgfshrz2d", write: { action: "update", value: { visibility: "" } } },
    });
  });

  test("a message too large to parse names a record only when Tap's own fields do", () => {
    const named = (fields: object) => parseEvent(record({ action: "update", ...fields, record: { pad: PAD } }));
    expect(named({ collection: "app.bsky.feed.post" })).toEqual({ ok: false, id: 7, reason: "too_large" });
    expect(named({ rkey: 'a","rkey":"b' })).toEqual({ ok: false, id: 7, reason: "too_large" });
    expect(named({ rev: "later" })).toEqual({ ok: false, id: 7, reason: "too_large" });
    expect(named({ did: "did:plc:no" })).toEqual({ ok: false, id: 7, reason: "too_large" });
  });

  test("a handle that does not verify is kept as none", () => {
    const identity = (handle: string) =>
      parseEvent(
        JSON.stringify({ id: 8, type: "identity", identity: { did: DID, handle, is_active: true, status: "active" } }),
      );
    for (const handle of ["handle.invalid", ""]) expect(identity(handle)).toMatchObject({ event: { handle: null } });
  });

  test("a message without an id cannot be acked", () => {
    expect(parseEvent("{")).toEqual({ ok: false, reason: "not_json" });
    expect(parseEvent(JSON.stringify({ type: "record" }))).toEqual({ ok: false, reason: "no_id" });
  });
});
