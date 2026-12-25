import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { createVersionedRecord } from "./record-store.ts";
import type { PublicRecordRead } from "./public-page.ts";
import { documentCommit } from "./page-commit.ts";
import { ACCENTS, createStyles, DEFAULT_STYLE, publicStyle, readStyle, TYPOGRAPHIES } from "./style.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-12-09T00:00:00.000Z";

describe("readStyle", () => {
  test("the lists are the known values of both lexicons", async () => {
    type Fields = { properties: Record<string, { knownValues?: string[] }> };
    const lexicon = async <T>(name: string) =>
      (await Bun.file(
        new URL(`../../../../../packages/lexicons/lexicons/sh/unset/actor/${name}.json`, import.meta.url),
      ).json()) as { defs: T };
    const page = await lexicon<{ style: Fields }>("page");
    const earlier = await lexicon<{ main: { record: Fields } }>("style");
    for (const { properties } of [page.defs.style, earlier.defs.main.record]) {
      expect(properties.accent?.knownValues).toEqual([...ACCENTS]);
      expect(properties.typography?.knownValues).toEqual([...TYPOGRAPHIES]);
    }
  });

  test("no record reads as the default look", () => {
    expect(readStyle(null)).toEqual({ accent: "default", typography: "default" });
  });

  test("a missing field reads as default", () => {
    expect(readStyle({ accent: "rose" })).toEqual({ accent: "rose", typography: "default" });
  });

  test("a value this version does not know reads as default", () => {
    expect(readStyle({ accent: "teal", typography: 5 })).toEqual(DEFAULT_STYLE);
  });
});

type Failure = "scope_missing" | "pds_unreachable" | "session_ended";

/** A member's main page in memory: a write swapped on another head than the current one is refused. */
function pageOf(first: Record<string, unknown> | null) {
  const held: {
    page: typeof first;
    head: number;
    writes: number;
    lost: boolean;
    mayDelete: boolean;
    refuses?: Failure;
  } = {
    page: first,
    head: 0,
    writes: 0,
    lost: false,
    mayDelete: true,
  };
  /** Deletes the earlier record, which a commit may do beside its write of the page. */
  const earlier = { drop: () => {} };
  /** What another app does to the repo between a save's read and its write, once each. */
  const meanwhile: (() => void)[] = [];
  const repo: Parameters<typeof createStyles>[0] = {
    latestCommit: async () => ({ ok: true, cid: `head-${held.head}` }),
    loadPage: async () => ({ ok: true, value: structuredClone(held.page) }),
    applyWrites: async (_did, writes, swap) => {
      meanwhile.shift()?.();
      if (held.refuses !== undefined) return { ok: false, failure: held.refuses };
      if (swap !== `head-${held.head}`) return { ok: false, failure: "conflict" };
      const [write, dropped, ...more] = writes;
      if (more.length > 0 || write?.op !== "update" || write.collection !== "sh.unset.actor.page")
        throw new Error("only the page is written");
      if (dropped !== undefined) {
        if (dropped.op !== "delete" || dropped.collection !== "sh.unset.actor.style") throw new Error("not that one");
        if (!held.mayDelete) return { ok: false, failure: "scope_missing" };
        earlier.drop();
      }
      held.page = { ...write.record };
      held.head += 1;
      held.writes += 1;
      return held.lost ? { ok: false, failure: "unconfirmed" } : { ok: true, records: [] };
    },
  };
  return { held, meanwhile, repo, earlier };
}

/** A repo holding one look in its earlier record, which is only ever read or deleted, and `page`. */
function repo(record: unknown, failure?: Failure, page = pageOf(null)) {
  const held = { record, cid: record === null ? null : ("cid-0" as string | null) };
  page.earlier.drop = () => {
    if (held.record === null) throw new Error("the PDS deletes no record that is not there");
    held.record = held.cid = null;
  };
  const styles = createStyles(
    page.repo,
    createVersionedRecord({
      load: async () =>
        failure === undefined ? { ok: true, value: held.record, cid: held.cid } : { ok: false, failure },
      save: async () => {
        throw new Error("nothing writes the earlier record");
      },
    }),
  );
  return { held, page, styles };
}

const EMPTY = { $type: "sh.unset.actor.page", visibility: "only-me", cards: [] };

describe("createStyles", () => {
  test("get reads the stored look and its version, which is empty before there is a record", async () => {
    expect(await repo({ accent: "green" }).styles.get(DID)).toEqual({
      ok: true,
      style: { accent: "green", typography: "default", cid: "cid-0" },
    });
    expect(await repo(null).styles.get(DID)).toEqual({ ok: true, style: { ...DEFAULT_STYLE, cid: "" } });
  });

  test("a stored look that comes without its version cannot be edited, so it is not answered as one", async () => {
    const { held, page, styles } = repo({ accent: "green" }, undefined, pageOf(EMPTY));
    held.cid = null;
    expect(await styles.get(DID)).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(await styles.edit(DID, { accent: "green" }, "")).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(page.held.writes).toBe(0);
  });

  test("the later of two edits chosen over one look is a conflict and writes nothing", async () => {
    for (const first of [null, { accent: "green" }]) {
      const { page, styles } = repo(first, undefined, pageOf(EMPTY));
      const opened = await styles.get(DID);
      if (!opened.ok) throw new Error(opened.reason);
      expect(await styles.edit(DID, { accent: "blue" }, opened.style.cid)).toMatchObject({ ok: true });
      for (const later of [{ accent: "rose" }, { typography: "mono" }] as const)
        expect(await styles.edit(DID, later, opened.style.cid)).toEqual({ ok: false, reason: "conflict" });
      expect(page.held).toMatchObject({ page: { style: { accent: "blue" } }, writes: 1 });
      expect(page.held.page).not.toHaveProperty("style.typography");
    }
  });

  test("a missing scope, an ended session and an unreachable PDS keep their reason", async () => {
    for (const failure of ["scope_missing", "pds_unreachable", "session_ended"] as const) {
      const page = pageOf(EMPTY);
      page.held.refuses = failure;
      expect(await repo(null, undefined, page).styles.edit(DID, { accent: "blue" }, "")).toEqual({
        ok: false,
        reason: failure,
      });
    }
  });
});

describe("a member without a page", () => {
  const earlier = { $type: "sh.unset.actor.style", createdAt: NOW, accent: "rose", tokens: { radius: "2" } };

  test("is told so when they save a look, and nothing is written: no page, no record of its own", async () => {
    for (const record of [null, earlier])
      for (const cid of ["", "cid-0", "older"]) {
        const w = repo(record);
        expect(await w.styles.edit(DID, { accent: "blue" }, cid)).toEqual({ ok: false, reason: "no_page" });
        expect(w.page.held).toMatchObject({ page: null, writes: 0 });
        expect(w.held.record).toEqual(record);
      }
  });

  test("keeps a look stored in the earlier record: it is shown, and read as theirs", async () => {
    const w = repo(earlier);
    expect(await w.styles.get(DID)).toMatchObject({ ok: true, style: { accent: "rose", cid: "cid-0" } });
    const shown = await publicStyle(async (collection) =>
      collection === "sh.unset.actor.style" ? { ok: true, value: earlier } : { ok: false, reason: "not_found" },
    );
    expect(shown.accent).toBe("rose");
  });

  test("saves the same choice once their page is there, with what the earlier record held", async () => {
    for (const record of [null, earlier]) {
      const w = repo(record);
      const opened = await w.styles.get(DID);
      if (!opened.ok) throw new Error(opened.reason);
      const { cid } = opened.style;
      expect(await w.styles.edit(DID, { typography: "mono" }, cid)).toMatchObject({ reason: "no_page" });
      const first = documentCommit({
        did: DID,
        existingPage: null,
        cards: [{ op: "create", rkey: "3jzfcijpj2z2a", record: {} }],
        places: [{ rkey: "3jzfcijpj2z2a" }],
        now: NOW,
      });
      const page = first.ok ? first.writes.find((write) => write.collection === "sh.unset.actor.page") : undefined;
      if (page?.record === undefined) throw new Error("no first page");
      w.page.held.page = page.record;
      expect(await w.styles.edit(DID, { typography: "mono" }, cid)).toMatchObject({ ok: true });
      const kept = record === null ? {} : { accent: "rose", tokens: { radius: "2" } };
      expect(w.page.held.page).toEqual({ ...page.record, style: { ...kept, typography: "mono" } });
      expect(w.held.record).toBeNull();
    }
  });

  test("gets none back when the page is deleted between the save's read and its write", async () => {
    const w = repo(null, undefined, pageOf(EMPTY));
    w.page.meanwhile.push(() => {
      w.page.held.page = null;
      w.page.held.head += 1;
    });
    expect(await w.styles.edit(DID, { accent: "blue" }, "")).toEqual({ ok: false, reason: "no_page" });
    expect(w.page.held).toMatchObject({ page: null, writes: 0 });
  });
});

describe("a page without cards", () => {
  test("that lost its last card keeps its look, which can still be changed", async () => {
    const rkey = "3jzfcijpj2z2a";
    const page = {
      ...EMPTY,
      createdAt: NOW,
      cards: [{ uri: `at://${DID}/sh.unset.card/${rkey}` }],
      style: { accent: "green" },
    };
    const last = documentCommit({
      did: DID,
      existingPage: page,
      cards: [{ op: "delete", rkey }],
      places: [],
      now: NOW,
    });
    const left = last.ok ? last.writes.find((write) => write.collection === "sh.unset.actor.page") : undefined;
    expect(left).toMatchObject({ op: "update", record: { ...page, cards: [] } });
    const w = repo(null, undefined, pageOf({ ...left?.record }));
    const now = await w.styles.get(DID);
    if (!now.ok) throw new Error(now.reason);
    expect(now.style.accent).toBe("green");
    expect(await w.styles.edit(DID, { accent: "blue" }, now.style.cid)).toMatchObject({ ok: true });
    expect(w.page.held.page).toEqual({ ...page, cards: [], style: { accent: "blue" } });
  });

  test("that another app made gets the look alone: no level, no list of cards, nothing else", async () => {
    for (const page of [
      { $type: "sh.unset.actor.page", createdAt: NOW },
      { $type: "sh.unset.actor.page", createdAt: NOW, sections: [{ theirs: true }], cards: "none" },
      { $type: "sh.unset.actor.page", createdAt: NOW, cards: [{ uri: "at://did:plc:b/com.example.card/1" }] },
    ]) {
      const w = repo(null, undefined, pageOf(page));
      expect(await w.styles.edit(DID, { accent: "blue" }, "")).toMatchObject({ ok: true });
      expect(w.page.held.page).toEqual({ ...page, style: { accent: "blue" } });
    }
  });
});

describe("the look a page shows", () => {
  const shown = (page: PublicRecordRead, earlier: PublicRecordRead) =>
    publicStyle(async (collection) => (collection === "sh.unset.actor.page" ? page : earlier));
  const found = (value: unknown): PublicRecordRead => ({ ok: true, value });
  const missing: PublicRecordRead = { ok: false, reason: "not_found" };
  const earlier = found({ accent: "rose", typography: "mono" });

  test("is the page's own, whole: the earlier record adds nothing to it", async () => {
    expect(await shown(found({ style: { accent: "blue" } }), earlier)).toEqual({
      accent: "blue",
      typography: "default",
    });
    expect(await shown(found({ style: {} }), earlier)).toEqual(DEFAULT_STYLE);
  });

  test("is the earlier record's while the page carries none, or something that is no look", async () => {
    for (const page of [missing, found({ cards: [] }), found({ style: "blue" }), found({ style: ["blue"] })])
      expect(await shown(page, earlier)).toEqual({ accent: "rose", typography: "mono" });
    expect(await shown(found({ cards: [] }), missing)).toEqual(DEFAULT_STYLE);
  });

  test("a field of the page's look that breaks the lexicon or is not known is the default, and hides no other", async () => {
    for (const accent of [7, "teal", null, {}])
      expect(await shown(found({ style: { accent, typography: "classic" } }), earlier)).toEqual({
        accent: "default",
        typography: "classic",
      });
  });

  test("is the default, not the earlier one, when the page could not be read", async () => {
    for (const reason of ["unavailable", "failed"] as const)
      expect(await shown({ ok: false, reason }, earlier)).toEqual(DEFAULT_STYLE);
  });
});

describe("a look in the page's record", () => {
  const page = {
    $type: "sh.unset.actor.page",
    createdAt: "2026-01-01T00:00:00.000Z",
    visibility: "followers",
    cards: [{ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2a`, theirs: true }, { broken: 1 }],
    another: { app: "field" },
    style: { accent: "green", typography: "teal-serif", tokens: { radius: "2" } },
  };
  const world = (first: Record<string, unknown> = page) => repo({ accent: "rose" }, undefined, pageOf(first));
  const opened = async ({ styles }: ReturnType<typeof repo>) => {
    const read = await styles.get(DID);
    if (!read.ok) throw new Error(read.reason);
    return read.style;
  };

  test("is read and changed there alone: the page's level, cards and other fields go back as they were", async () => {
    const w = world();
    const before = await opened(w);
    expect(before).toMatchObject({ accent: "green", typography: "default" });
    const saved = await w.styles.edit(DID, { accent: "blue" }, before.cid);
    expect(saved).toMatchObject({ ok: true, style: { accent: "blue" } });
    expect(w.page.held.page).toEqual({ ...page, style: { ...page.style, accent: "blue" } });
    expect(w.held.record).toBeNull();
    // The answer's version is the one the next save names.
    expect(saved).toEqual({ ok: true, style: await opened(w) });
  });

  test("a change to a card or the level is no newer look: the save goes through and keeps it", async () => {
    const w = world();
    const { cid } = await opened(w);
    w.page.held.page = { ...page, visibility: "only-me", cards: [] };
    w.page.held.head += 1;
    expect(await w.styles.edit(DID, { accent: "blue" }, cid)).toMatchObject({ ok: true });
    expect(w.page.held.page).toMatchObject({ visibility: "only-me", cards: [], style: { accent: "blue" } });
  });

  test("a page closed between the save's read and its write stays closed", async () => {
    const w = world({ ...page, visibility: "public" });
    const { cid } = await opened(w);
    w.page.meanwhile.push(() => {
      w.page.held.page = { ...page, visibility: "only-me" };
      w.page.held.head += 1;
    });
    expect(await w.styles.edit(DID, { accent: "blue" }, cid)).toMatchObject({ ok: true });
    expect(w.page.held.page).toMatchObject({ visibility: "only-me", style: { accent: "blue" } });
    expect(w.page.held.writes).toBe(1);
  });

  test("the later of two choices made over one look is a conflict and writes nothing, however late it is found", async () => {
    const early = world();
    const { cid } = await opened(early);
    await early.styles.edit(DID, { accent: "blue" }, cid);
    expect(await early.styles.edit(DID, { accent: "rose" }, cid)).toEqual({ ok: false, reason: "conflict" });
    expect(await early.styles.edit(DID, { accent: "blue" }, cid)).toMatchObject({ ok: true });
    expect(early.page.held).toMatchObject({ page: { style: { accent: "blue" } }, writes: 1 });

    const late = world();
    late.page.meanwhile.push(() => {
      late.page.held.page = { ...page, style: { accent: "violet" } };
      late.page.held.head += 1;
    });
    expect(await late.styles.edit(DID, { accent: "rose" }, cid)).toEqual({ ok: false, reason: "conflict" });
    expect(late.page.held).toMatchObject({ page: { style: { accent: "violet" } }, writes: 0 });
  });

  test("a save whose answer was lost is said to be unknown, and sent again it is saved once", async () => {
    const w = world();
    const { cid } = await opened(w);
    w.page.held.lost = true;
    expect(await w.styles.edit(DID, { accent: "blue" }, cid)).toEqual({ ok: false, reason: "pds_unreachable" });
    w.page.held.lost = false;
    expect(await w.styles.edit(DID, { accent: "blue" }, cid)).toMatchObject({ ok: true, style: { accent: "blue" } });
    expect(w.page.held.writes).toBe(1);
  });

  test("a repo that never stands still is not written over: the member may try again", async () => {
    const w = world();
    const { cid } = await opened(w);
    w.page.meanwhile.push(...Array.from({ length: 9 }, () => () => void (w.page.held.head += 1)));
    expect(await w.styles.edit(DID, { accent: "blue" }, cid)).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(w.page.held).toMatchObject({ page, writes: 0 });
  });

  test("a broken field another app left is dropped by the next save, and hides no other", async () => {
    const w = world({ ...page, style: { accent: 7, typography: "classic" } });
    const before = await opened(w);
    expect(before).toMatchObject({ accent: "default", typography: "classic" });
    expect(await w.styles.edit(DID, { typography: "mono" }, before.cid)).toMatchObject({ ok: true });
    expect(w.page.held.page).toEqual({ ...page, style: { typography: "mono" } });
  });
});

describe("the first look saved on a page that has none yet", () => {
  const page = { $type: "sh.unset.actor.page", visibility: "only-me", cards: [], another: "field" };
  const earlier = {
    $type: "sh.unset.actor.style",
    createdAt: "2026-01-01T00:00:00.000Z",
    accent: "rose",
    typography: "mono",
    tokens: { radius: "2" },
  };

  test("goes into the page with the rest of the earlier look, whose record goes in the same commit", async () => {
    const w = repo(earlier, undefined, pageOf(page));
    const saved = await w.styles.edit(DID, { accent: "blue" }, "cid-0");
    expect(saved).toMatchObject({ ok: true, style: { accent: "blue", typography: "mono" } });
    expect(w.page.held.page).toEqual({
      ...page,
      style: { accent: "blue", typography: "mono", tokens: { radius: "2" } },
    });
    expect(w.held.record).toBeNull();
    expect(w.page.held.writes).toBe(1);
    // The next save is made over the look in the page.
    if (!saved.ok) throw new Error(saved.reason);
    expect(await w.styles.edit(DID, { accent: "green" }, saved.style.cid)).toMatchObject({ ok: true });
  });

  test("does not come back once its page is deleted, nor on the page made after it", async () => {
    const w = repo(earlier, undefined, pageOf(page));
    expect(await w.styles.edit(DID, { accent: "blue" }, "cid-0")).toMatchObject({ ok: true });
    for (const next of [null, page]) {
      w.page.held.page = next;
      expect(await w.styles.get(DID)).toEqual({ ok: true, style: { ...DEFAULT_STYLE, cid: "" } });
    }
  });

  test("is saved with a grant that may not delete the earlier record, which then shows again without the page", async () => {
    const w = repo(earlier, undefined, pageOf(page));
    w.page.held.mayDelete = false;
    const saved = await w.styles.edit(DID, { accent: "blue" }, "cid-0");
    expect(saved).toMatchObject({ ok: true, style: { accent: "blue", typography: "mono" } });
    expect(w.page.held).toMatchObject({ page: { style: { accent: "blue" } }, writes: 1 });
    expect(w.held.record).toEqual(earlier);
    w.page.held.page = null;
    expect(await w.styles.get(DID)).toMatchObject({ style: { accent: "rose" } });
    // The next save with a grant that may, takes it away.
    w.page.held.page = { ...page, style: { accent: "blue" } };
    w.page.held.mayDelete = true;
    const now = await w.styles.get(DID);
    if (!now.ok) throw new Error(now.reason);
    expect(await w.styles.edit(DID, { accent: "green" }, now.style.cid)).toMatchObject({ ok: true });
    expect(w.held.record).toBeNull();
  });

  test("a later one is saved though the earlier record cannot be read: nothing of it counts any more", async () => {
    const w = repo(earlier, "pds_unreachable", pageOf({ ...page, style: { accent: "blue" } }));
    const now = await w.styles.get(DID);
    if (!now.ok) throw new Error(now.reason);
    expect(await w.styles.edit(DID, { accent: "green" }, now.style.cid)).toMatchObject({ ok: true });
    expect(w.held.record).toEqual(earlier);
  });

  test("needs no earlier look", async () => {
    const w = repo(null, undefined, pageOf(page));
    expect(await w.styles.edit(DID, { typography: "classic" }, "")).toMatchObject({ ok: true });
    expect(w.page.held.page).toEqual({ ...page, style: { typography: "classic" } });
    expect(w.held.record).toBeNull();
  });

  test("chosen over an earlier look that changed since is a conflict and writes nothing", async () => {
    const w = repo(earlier, undefined, pageOf(page));
    expect(await w.styles.edit(DID, { accent: "blue" }, "older")).toEqual({ ok: false, reason: "conflict" });
    expect(w.page.held.writes).toBe(0);
    expect(w.held.record).toEqual(earlier);
  });

  test("is not saved when the earlier look cannot be read: it would be lost", async () => {
    const w = repo(earlier, "pds_unreachable", pageOf(page));
    expect(await w.styles.edit(DID, { accent: "blue" }, "cid-0")).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(w.page.held.writes).toBe(0);
  });
});
