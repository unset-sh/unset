import { describe, expect, test } from "vitest";
import {
  addedDraft,
  cleared,
  type Draft,
  draftsAfterDelete,
  draftsAfterDiscard,
  draftsAfterDrag,
  draftsAfterMove,
  draftsAfterReload,
  draftsAtLevels,
  draftsAfterResize,
  draftsAfterSave,
  draftsAfterSize,
  edited,
  newDraft,
  openedDraft,
  openedDrafts,
  type Sent,
  saveBytes,
  shown,
  toSend,
  unfinished,
  emptyPictures,
} from "./drafts.ts";
import type { OwnedCard } from "#lib/card-board/cards.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";

/** What a save sent: each draft's words, by draft id. */
const sentAs = (words: readonly (readonly [string, string])[]): Map<string, Sent> =>
  new Map(words.map(([id, text]) => [id, { id, rkey: "", cid: "", text }]));
/** draftsAfterSave for a save that deleted nothing. */
const after = (cards: readonly OwnedCard[], local: readonly Draft[], sent: ReadonlyMap<string, Sent>) =>
  draftsAfterSave(cards, local, sent, new Set());

const first = { kind: "text" as const, rkey: "3jzfcijpj2z2a", cid: "cid-a1", text: "A day on the coast." };
const second = { kind: "text" as const, rkey: "3jzfcijpj2z2b", cid: "cid-b1", text: "The tide." };

describe("draftsAfterSave", () => {
  test("a saved card takes the reloaded CID and is no longer changed", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "The light goes." }, openedDraft(second)];
    const drafts = after(
      [{ ...first, cid: "cid-a2", text: "The light goes." }, second],
      local,
      sentAs([[first.rkey, "The light goes."]]),
    );
    expect(drafts).toEqual([
      {
        ...openedDraft(first),
        cid: "cid-a2",
        card: { kind: "text", text: "The light goes." },
        opened: "The light goes.",
        text: "The light goes.",
      },
      openedDraft(second),
    ]);
  });

  test("a new card is found by its key, whatever order the cards come back in", () => {
    const local: Draft[] = [
      { ...newDraft("draft-1"), text: "One" },
      { ...newDraft("draft-2"), text: "Two" },
    ];
    const [one, two] = local.map(({ key }) => key) as [string, string];
    const drafts = after(
      [
        { kind: "text" as const, rkey: two, cid: "cid-2", text: "Two" },
        { kind: "text" as const, rkey: one, cid: "cid-1", text: "One" },
      ],
      local,
      new Map(toSend(local).map((entry) => [entry.id, entry])),
    );
    expect(drafts.map((draft) => [draft.id, draft.rkey, draft.cid, draft.opened === draft.text])).toEqual([
      ["draft-1", one, "cid-1", true],
      ["draft-2", two, "cid-2", true],
    ]);
  });

  test("a card that was not written keeps its words and the CID it opened", () => {
    const local: Draft[] = [
      { ...openedDraft(first), text: "Refused words" },
      { ...newDraft("draft-1"), text: "Refused new card" },
      { ...newDraft("draft-2"), text: "Not sent yet" },
    ];
    const drafts = after(
      [first],
      local,
      sentAs([
        [first.rkey, "Refused words"],
        ["draft-1", "Refused new card"],
      ]),
    );
    expect(drafts).toEqual(local);
  });

  test("a card changed elsewhere keeps the draft's words on the CID it opened, so the next save conflicts", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "Mine" }];
    const drafts = after([{ ...first, cid: "cid-a9", text: "Theirs" }], local, sentAs([[first.rkey, "Mine"]]));
    expect(drafts).toEqual(local);
  });

  test("words typed while the save was out stay unsaved on the new CID", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "Sent, then more" }];
    const drafts = after([{ ...first, cid: "cid-a2", text: "Sent" }], local, sentAs([[first.rkey, "Sent"]]));
    expect(drafts).toEqual([
      {
        ...openedDraft(first),
        cid: "cid-a2",
        card: { kind: "text", text: "Sent" },
        opened: "Sent",
        text: "Sent, then more",
      },
    ]);
  });

  test("an unedited card follows the reload, and a card made elsewhere is added", () => {
    const made = { kind: "text" as const, rkey: "3other", cid: "cid-o", text: "From another device" };
    const drafts = after(
      [{ ...first, cid: "cid-a5", text: "Edited elsewhere" }, made],
      [openedDraft(first)],
      sentAs([]),
    );
    expect(drafts).toEqual([
      { ...openedDraft({ ...first, cid: "cid-a5", text: "Edited elsewhere" }) },
      openedDraft(made),
    ]);
  });

  // The preview's reload holds no cards, so a new card would get no rkey while a save is out.
  test("a save answered against an empty reload leaves a new card without its rkey", () => {
    const local: Draft[] = [{ ...newDraft("draft-1"), text: "New" }];
    expect(after([], local, sentAs([["draft-1", "New"]]))).toEqual(local);
    expect(draftsAfterReload([{ kind: "text" as const, rkey: "3new", cid: "cid-n", text: "New" }], local)).toEqual([
      local[0],
      openedDraft({ kind: "text" as const, rkey: "3new", cid: "cid-n", text: "New" }),
    ]);
  });
});

describe("draftsAfterReload", () => {
  test("a reload never drops typed words, and an unedited card follows its reloaded card", () => {
    const local: Draft[] = [
      { ...openedDraft(first), text: "Typed, not saved" },
      openedDraft(second),
      { ...newDraft("draft-0"), text: "A new card" },
    ];
    const drafts = draftsAfterReload(
      [
        { ...first, cid: "cid-a2", text: "Changed elsewhere" },
        { ...second, cid: "cid-b2", text: "Tide." },
      ],
      local,
    );
    expect(drafts).toEqual([local[0], { ...openedDraft({ ...second, cid: "cid-b2", text: "Tide." }) }, local[2]]);
  });

  test("an empty reload (the public view's) leaves every draft as it is", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "Mine" }, openedDraft(second)];
    expect(draftsAfterReload([], local)).toEqual(local);
  });

  test("a page of only an empty new card takes the reloaded cards", () => {
    expect(draftsAfterReload([first], [{ ...newDraft("draft-0"), text: "" }])).toEqual([openedDraft(first)]);
  });

  test("reloading after a reconciled save adds nothing twice", () => {
    const saved = [{ kind: "text" as const, rkey: "3new", cid: "cid-n", text: "New" }, first];
    const local: Draft[] = [
      openedDraft(first),
      { ...openedDraft({ kind: "text" as const, rkey: "3new", cid: "cid-n", text: "New" }), id: "draft-1" },
    ];
    expect(draftsAfterReload(saved, local)).toEqual(local);
  });
});

describe("saveBytes", () => {
  test("counts the urlencoded body enhance sends, so a save over the gate's limit is caught before it goes", () => {
    const form = new FormData();
    form.append("rkey", "");
    form.append("cid", "");
    form.append("text", "é & ü\n");
    expect(saveBytes(form)).toBe(new TextEncoder().encode("rkey=&cid=&text=%C3%A9+%26+%C3%BC%0A").length);
    const large = new FormData();
    large.append("text", "x".repeat(MAX_SAVE_BYTES));
    expect(saveBytes(large)).toBeGreaterThan(MAX_SAVE_BYTES);
  });
});

/** A text card's full-width row: two rows tall, its least. */
const full = (y: number) => ({ x: 0, y, w: 5, h: 2 });

describe("toSend", () => {
  test("only what changed goes, with a layout or surface only when it changed", () => {
    const drafts: Draft[] = [
      { ...openedDraft(first), text: "New words" },
      { ...openedDraft(second), surface: "outlined" },
      openedDraft({ kind: "text" as const, rkey: "3same", cid: "cid-s", text: "Same" }),
      { ...newDraft("draft-1"), text: "Fresh" },
      newDraft("draft-2"),
    ];
    expect(toSend(drafts)).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, text: "New words" },
      { id: second.rkey, rkey: second.rkey, cid: second.cid, restyle: true, surface: "outlined" },
      { id: "draft-1", rkey: "", cid: "", key: drafts[3]?.key, text: "Fresh" },
    ]);
  });

  test("a page stored in another order than its places sends nothing until its member changes something", () => {
    const top = { ...first, layout: { x: 0, y: 0, w: 2, h: 2 } };
    const right = { ...second, layout: { x: 2, y: 0, w: 2, h: 2 } };
    const below = {
      kind: "text" as const,
      rkey: "3jzfcijpj2z2c",
      cid: "cid-c1",
      text: "Below.",
      layout: { x: 0, y: 2, w: 2, h: 2 },
    };
    // As a change of who sees a card leaves it: that card comes last.
    const read = [below, right, top];
    const drafts = openedDrafts(read);
    expect(drafts.map((draft) => draft.id)).toEqual([top.rkey, right.rkey, below.rkey]);
    expect(toSend(drafts)).toEqual([]);
    const edited = drafts.map((draft) => (draft.id === top.rkey ? { ...draft, text: "Edited" } : draft));
    expect(toSend(edited)).toEqual([{ id: top.rkey, rkey: top.rkey, cid: top.cid, text: "Edited" }]);
    // A move still names every card, in the order it leaves.
    const moved = draftsAfterMove(drafts, below.rkey, "earlier") ?? [];
    expect(toSend(moved).map((entry) => entry.id)).toEqual(moved.map((draft) => draft.id));
    expect(moved).toHaveLength(3);
    // The same when the cards moved elsewhere since: the drafts keep the order they opened in.
    const elsewhere = [{ ...top, layout: below.layout }, right, { ...below, layout: top.layout }];
    expect(toSend(draftsAfterReload(elsewhere, drafts))).toEqual([]);
  });

  test("a deleted card goes as a delete, and a deleted card with edits sends nothing else", () => {
    expect(toSend([{ ...openedDraft(first), text: "Edited", deleted: true }, openedDraft(second)])).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, delete: true },
    ]);
  });

  test("once a card moves, every other saved card goes as a place, without its words, in reading order", () => {
    const moved = draftsAfterMove([openedDraft(first), { ...openedDraft(second), text: "Edited" }], second.rkey, "up");
    expect(moved?.map((draft) => draft.id)).toEqual([second.rkey, first.rkey]);
    expect(toSend(moved ?? [])).toEqual([
      { id: second.rkey, rkey: second.rkey, cid: second.cid, text: "Edited", layout: full(0), from: [null] },
      { id: first.rkey, rkey: first.rkey, cid: first.cid, place: true, layout: full(2), from: [null] },
    ]);
  });

  test("an emptied saved card is deleted by the save, even when it was also moved or restyled", () => {
    const moved = draftsAfterMove([{ ...openedDraft(first), text: "  " }, openedDraft(second)], second.rkey, "up");
    expect(toSend(moved ?? [])).toEqual([
      { id: second.rkey, rkey: second.rkey, cid: second.cid, place: true, layout: full(0), from: [null] },
      { id: first.rkey, rkey: first.rkey, cid: first.cid, delete: true },
    ]);
    expect(toSend([{ ...openedDraft(first), text: "", surface: "plain" }])).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, delete: true },
    ]);
  });

  test("a new surface goes with new words in their edit, and alone as a restyle with a changed layout", () => {
    expect(toSend([{ ...openedDraft(first), text: "New words", surface: "plain" }])).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, text: "New words", surface: "plain" },
    ]);
    const moved = draftsAfterMove(
      [{ ...openedDraft(first), surface: "plain" }, openedDraft(second)],
      first.rkey,
      "down",
    );
    expect(toSend(moved ?? [])).toEqual([
      { id: second.rkey, rkey: second.rkey, cid: second.cid, place: true, layout: full(0), from: [null] },
      {
        id: first.rkey,
        rkey: first.rkey,
        cid: first.cid,
        restyle: true,
        surface: "plain",
        layout: full(2),
        from: [null],
      },
    ]);
  });

  test("a card of any other kind goes as a restyle, a place or a delete, never with words", () => {
    const skills = { kind: "skills" as const, items: ["Svelte"], rkey: "3skills", cid: "cid-k" };
    const other = { kind: "unknown" as const, rkey: "3other", cid: "cid-u", surface: "plain" as const };
    const opened = openedDrafts([skills, other, first]);
    expect(opened.map((draft) => [draft.card.kind, draft.text])).toEqual([
      ["skills", ""],
      ["unknown", ""],
      ["text", first.text],
    ]);
    expect(toSend(opened)).toEqual([]);
    const [skillsDraft, otherDraft, firstDraft] = opened as [Draft, Draft, Draft];
    expect(toSend([{ ...skillsDraft, surface: "outlined" }, { ...otherDraft, deleted: true }, firstDraft])).toEqual([
      { id: skills.rkey, rkey: skills.rkey, cid: skills.cid, restyle: true, surface: "outlined" },
      { id: other.rkey, rkey: other.rkey, cid: other.cid, delete: true },
    ]);
    const moved = draftsAfterMove(opened, first.rkey, "up");
    const placed = toSend(moved ?? []);
    expect(placed.map((entry) => entry.id)).toEqual(moved?.map((draft) => draft.id));
    for (const entry of placed)
      expect(Object.keys(entry).sort()).toEqual(["cid", "from", "id", "layout", "place", "rkey"]);
  });
});

describe("addedDraft", () => {
  test("a new card starts two by two after the last card, unchanged until it is written in or moved", () => {
    const empty = addedDraft([], "draft-0");
    expect(empty.layout).toEqual({ x: 0, y: 0, w: 2, h: 2 });
    const next = addedDraft([{ ...openedDraft(first), layout: { x: 0, y: 0, w: 2, h: 2 } }], "draft-1");
    expect(next.layout).toEqual({ x: 2, y: 0, w: 2, h: 2 });
    expect(toSend([next])).toEqual([]);
    expect(toSend([{ ...next, text: "Hello" }])).toEqual([
      { id: "draft-1", rkey: "", cid: "", key: next.key, text: "Hello", layout: { x: 2, y: 0, w: 2, h: 2 } },
    ]);
  });
});

describe("draftsAfterDelete", () => {
  const left = { x: 0, y: 0, w: 2, h: 2 };
  const right = { x: 2, y: 0, w: 2, h: 2 };
  const saved = { ...openedDraft(first), layout: left, openedLayout: left };

  test("a deleted saved card leaves the grid but stays among the drafts, to be deleted by the next save", () => {
    const added = addedDraft([saved], "draft-0");
    const result = draftsAfterDelete([saved, added], first.rkey);
    expect(result?.map((draft) => [draft.id, draft.deleted])).toEqual([
      [first.rkey, true],
      ["draft-0", false],
    ]);
    expect(shown(result ?? []).map(({ item }) => item.id)).toEqual(["draft-0"]);
    expect(toSend(result ?? [])).toEqual([{ id: first.rkey, rkey: first.rkey, cid: "cid-a1", delete: true }]);
  });

  test("a cleared card the save deleted leaves the page, and no blank card takes its place", () => {
    const blank = { ...openedDraft(first), text: "" };
    const sent = new Map([[first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, delete: true as const }]]);
    expect(draftsAfterSave([], [blank], sent, new Set([first.rkey]))).toEqual([]);
  });

  test("a saved text card whose words were all cleared is deleted by the save", () => {
    const blank = { ...saved, text: "  \n" };
    expect(cleared(blank)).toBe(true);
    expect(cleared({ ...addedDraft([saved], "draft-0"), text: "" })).toBe(false);
    expect(toSend([blank])).toEqual([{ id: first.rkey, rkey: first.rkey, cid: "cid-a1", delete: true }]);
  });

  test("a card never saved just goes, and a card already deleted or missing is null", () => {
    const added = addedDraft([saved], "draft-0");
    expect(draftsAfterDelete([saved, added], "draft-0")).toEqual([saved]);
    expect(draftsAfterDelete([{ ...saved, deleted: true }], first.rkey)).toBeNull();
    expect(draftsAfterDelete([saved], "missing")).toBeNull();
  });

  test("a card added after a delete takes the cells the deleted card left", () => {
    const result = draftsAfterDelete([saved], first.rkey);
    expect(addedDraft(result ?? [], "draft-1").layout).toEqual(left);
  });

  test("a move lays out the cards on the grid and keeps the deleted ones, off it, for the save", () => {
    const other = { ...openedDraft(second), layout: right, openedLayout: right };
    const deleted = draftsAfterDelete([saved, other], first.rkey) ?? [];
    expect(
      draftsAfterMove(deleted, second.rkey, "left")?.map((draft) => [draft.id, draft.layout, draft.deleted]),
    ).toEqual([
      [second.rkey, { x: 1, y: 0, w: 2, h: 2 }, false],
      [first.rkey, left, true],
    ]);
  });
});

describe("where a moved card was", () => {
  const at = (x: number) => ({ x, y: 0, w: 2, h: 2 });
  const [opened, now, later] = [at(0), at(1), at(2)];
  const moved = { ...openedDraft(first), openedLayout: opened, layout: now };

  test("goes with its new place, also when it had none", () => {
    expect(toSend([moved])).toMatchObject([{ layout: now, from: [opened] }]);
    expect(toSend([{ ...moved, openedLayout: null }])).toMatchObject([{ layout: now, from: [null] }]);
  });

  test("names the place an unanswered save may have put it at too", () => {
    const out = new Map([
      [first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, place: true as const, layout: now }],
    ]);
    expect(toSend([{ ...moved, layout: later }], out)).toMatchObject([{ layout: later, from: [opened, now] }]);
  });

  test("is not said of a card that is new or stays", () => {
    const [stays] = toSend([{ ...moved, layout: opened ?? null, text: "New words" }]);
    expect(stays).not.toHaveProperty("from");
    expect(toSend([{ ...addedDraft([], "draft-0"), text: "Hello" }])[0]).not.toHaveProperty("from");
  });
});

describe("draftsAfterMove", () => {
  test("gives every card the place it is drawn at in the grid's order, and null for a move that changes nothing", () => {
    const drafts = [openedDraft(first), openedDraft(second)];
    expect(draftsAfterMove(drafts, first.rkey, "up")).toBeNull();
    expect(draftsAfterMove(drafts, "missing", "down")).toBeNull();
    expect(draftsAfterMove(drafts, first.rkey, "narrower")?.map((draft) => [draft.id, draft.layout])).toEqual([
      [first.rkey, { x: 0, y: 0, w: 4, h: 2 }],
      [second.rkey, full(2)],
    ]);
    expect(draftsAfterMove(drafts, first.rkey, "down")?.map((draft) => [draft.id, draft.layout])).toEqual([
      [second.rkey, full(0)],
      [first.rkey, full(2)],
    ]);
  });
});

describe("draftsAfterSave with deletes, layouts and surfaces", () => {
  const deletes = (local: readonly Draft[]) =>
    new Map<string, Sent>(
      local.map((draft) => [draft.id, { id: draft.id, rkey: draft.rkey, cid: draft.cid, delete: true }]),
    );

  test("a delete the answer names leaves the page; one it does not name stays marked", () => {
    const local = [
      { ...openedDraft(first), deleted: true },
      { ...openedDraft(second), deleted: true },
    ];
    expect(draftsAfterSave([second], local, deletes(local), new Set([first.rkey]))).toEqual([local[1]]);
  });

  test("a card an earlier save deleted never comes back from a read that predates the delete", () => {
    const local = [openedDraft(second), { ...newDraft("draft-c"), text: "New" }];
    const drafts = draftsAfterSave([first, second], local, sentAs([["draft-c", "New"]]), new Set([first.rkey]));
    expect(drafts.map((draft) => draft.rkey)).not.toContain(first.rkey);
  });

  test("a delete undone while it was out keeps the card's words as a card not saved yet", () => {
    const local = [{ ...openedDraft({ ...first, layout: full(0) }), text: "Kept" }];
    expect(draftsAfterSave([], local, deletes(local), new Set([first.rkey]))).toEqual([
      // Under a key of its own: the deleted card's never comes back.
      { ...newDraft(first.rkey), key: expect.not.stringMatching(first.rkey) as string, text: "Kept", layout: full(0) },
    ]);
  });

  test("a delete of a card of another kind undone while it was out keeps it as a new card, made again on save", () => {
    const skills = { kind: "skills" as const, items: ["Svelte"], rkey: "3skills", cid: "cid-k", layout: full(0) };
    const local = [{ ...openedDraft(skills), surface: "plain" as const }];
    const drafts = draftsAfterSave([], local, deletes(local), new Set([skills.rkey]));
    expect(drafts).toEqual([
      {
        ...newDraft(skills.rkey, "skills"),
        key: expect.any(String) as string,
        content: { kind: "skills", items: ["Svelte"] },
        layout: full(0),
        surface: "plain",
      },
    ]);
    expect(toSend(drafts)).toEqual([
      {
        id: skills.rkey,
        rkey: "",
        cid: "",
        key: drafts[0]?.key,
        content: { kind: "skills", items: ["Svelte"] },
        layout: full(0),
        surface: "plain",
      },
    ]);
  });

  test("a delete of an unknown card undone while it was out leaves the page: nothing can make it again", () => {
    const unknown = { kind: "unknown" as const, rkey: "3unknown", cid: "cid-u" };
    const local = [openedDraft(unknown)];
    expect(draftsAfterSave([], local, deletes(local), new Set([unknown.rkey]))).toEqual([]);
  });

  test("a restyle the card now holds under a new CID is taken as opened, unless the card changed elsewhere", () => {
    const skills = { kind: "skills" as const, items: ["Svelte"], rkey: "3skills", cid: "cid-k" };
    const local = [{ ...openedDraft(skills), surface: "plain" as const }];
    const sent = new Map<string, Sent>([
      [skills.rkey, { id: skills.rkey, rkey: skills.rkey, cid: skills.cid, restyle: true, surface: "plain" }],
    ]);
    const restyled = { ...skills, cid: "cid-k2", surface: "plain" as const };
    expect(draftsAfterSave([restyled], local, sent, new Set())).toEqual([openedDraft(restyled)]);
    const elsewhere = { ...restyled, items: ["Svelte", "Bun"] };
    expect(draftsAfterSave([elsewhere], local, sent, new Set())).toEqual(local);
  });

  test("a layout the page now holds is taken as opened, from an edit or a place, with the CID unchanged", () => {
    for (const sent of [
      { id: first.rkey, rkey: first.rkey, cid: first.cid, text: first.text, layout: full(1) },
      { id: first.rkey, rkey: first.rkey, cid: first.cid, place: true as const, layout: full(1) },
    ]) {
      const local = [{ ...openedDraft(first), layout: full(1) }];
      expect(draftsAfterSave([{ ...first, layout: full(1) }], local, new Map([[first.rkey, sent]]), new Set())).toEqual(
        [openedDraft({ ...first, layout: full(1) })],
      );
    }
  });

  test("a layout the page does not hold stays unsaved", () => {
    const local = [{ ...openedDraft(first), layout: full(1) }];
    const sent = new Map<string, Sent>([
      [first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, place: true, layout: full(1) }],
    ]);
    expect(draftsAfterSave([first], local, sent, new Set())).toEqual(local);
  });

  test("a surface the card now holds under a new CID is taken as opened", () => {
    const local = [{ ...openedDraft(first), surface: "plain" as const }];
    const sent = new Map<string, Sent>([
      [first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, text: first.text, surface: "plain" }],
    ]);
    expect(draftsAfterSave([{ ...first, cid: "cid-a2", surface: "plain" }], local, sent, new Set())).toEqual([
      openedDraft({ ...first, cid: "cid-a2", surface: "plain" }),
    ]);
  });
});

describe("draftsAfterSave with changes put back while the save was out", () => {
  const card = { ...first, layout: full(0) };
  const put = (sent: Partial<Sent>, now: OwnedCard) =>
    draftsAfterSave(
      [now],
      [openedDraft(card)],
      new Map([[card.rkey, { id: card.rkey, rkey: card.rkey, cid: card.cid, ...sent } as Sent]]),
      new Set(),
    );

  test("words, a style and a place typed back or undone are edits of what the save wrote", () => {
    const words = put({ text: "Other" }, { ...card, cid: "cid-a2", text: "Other" });
    expect(toSend(words)).toMatchObject([{ cid: "cid-a2", text: card.text }]);
    const style = put({ restyle: true, surface: "plain" }, { ...card, cid: "cid-a2", surface: "plain" });
    expect(toSend(style)).toMatchObject([{ cid: "cid-a2", restyle: true, surface: "filled" }]);
    const place = put({ place: true, layout: full(3) }, { ...card, layout: full(3) });
    expect(toSend(place)).toMatchObject([{ place: true, layout: full(0) }]);
  });

  test("a place put back on a page that had none is the place the board shows", () => {
    const [next] = draftsAfterSave(
      [{ ...first, layout: full(3) }],
      [openedDraft(first)],
      new Map([[first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, place: true, layout: full(3) }]]),
      new Set(),
    );
    expect(next?.layout).toEqual(shown([openedDraft(first)])[0]?.place);
    expect(edited(next as Draft)).toBe(true);
  });

  test("a card the save did not write, and nobody changed, is simply as it was", () => {
    expect(put({ text: "Other" }, card)).toEqual([openedDraft(card)]);
  });

  test("a new card deleted while it was being created stays deleted, for the next save to take off the page", () => {
    const sent = new Map<string, Sent>([["draft-1", { id: "draft-1", rkey: "", cid: "", text: "New" }]]);
    const made: OwnedCard = { kind: "text", rkey: "3new", cid: "cid-n", text: "New" };
    for (const cards of [[made], []]) {
      const drafts = draftsAfterSave(cards, [], sent, new Set(), [{ rkey: "3new", cid: "cid-n", index: 0 }]);
      expect(shown(drafts)).toEqual([]);
      expect(toSend(drafts)).toEqual([{ id: "draft-1", rkey: "3new", cid: "cid-n", delete: true }]);
    }
  });
});

test("a reload keeps a draft that only moved or changed surface", () => {
  const local = [
    { ...openedDraft(first), layout: full(3) },
    { ...openedDraft(second), surface: "plain" as const },
  ];
  expect(
    draftsAfterReload(
      [
        { ...first, cid: "cid-a2" },
        { ...second, cid: "cid-b2" },
      ],
      local,
    ),
  ).toEqual(local);
});

test("a card with unsaved words stops being shown as still moving once the page says that it was moved", () => {
  const moving = { ...openedDraft({ ...first, visibility: "only-me", unfinished: "moving" }), text: "Not saved" };
  const [still] = draftsAtLevels([{ ...first, visibility: "only-me", unfinished: "moving" }], [moving]);
  expect(still?.unfinished).toBe("moving");
  const [done] = draftsAtLevels([{ ...first, visibility: "only-me" }], [moving]);
  expect(done).toEqual({ ...moving, unfinished: null });
});

describe("draftsAfterResize", () => {
  test("resizes the card from its corner and lays out the cards it covers, saving each as placed", () => {
    const drafts = [
      { ...openedDraft(first), layout: { x: 0, y: 0, w: 2, h: 2 } },
      { ...openedDraft(second), layout: { x: 2, y: 0, w: 2, h: 2 } },
    ];
    expect(draftsAfterResize(drafts, first.rkey, "se", -1, 0)).toBeNull();
    expect(draftsAfterResize(drafts, "missing", "se", 1, 0)).toBeNull();
    const next = draftsAfterResize(drafts, first.rkey, "se", 1, 1);
    expect(next?.map((draft) => [draft.id, draft.layout])).toEqual([
      [first.rkey, { x: 0, y: 0, w: 3, h: 3 }],
      [second.rkey, { x: 3, y: 0, w: 2, h: 2 }],
    ]);
    expect(toSend(next ?? [])).toEqual([
      {
        id: first.rkey,
        rkey: first.rkey,
        cid: first.cid,
        place: true,
        layout: { x: 0, y: 0, w: 3, h: 3 },
        from: [null],
      },
      {
        id: second.rkey,
        rkey: second.rkey,
        cid: second.cid,
        place: true,
        layout: { x: 3, y: 0, w: 2, h: 2 },
        from: [null],
      },
    ]);
  });
});

describe("each kind's own limits", () => {
  test("a card moves and resizes within its kind's sizes, and an unknown one within the loosest", () => {
    const contact = {
      kind: "contact" as const,
      buttons: [],
      rkey: "3contact",
      cid: "cid-c",
      layout: { x: 0, y: 0, w: 2, h: 1 },
    };
    const other = { kind: "unknown" as const, rkey: "3other", cid: "cid-u", layout: { x: 2, y: 0, w: 1, h: 1 } };
    const drafts = openedDrafts([contact, other]);
    expect(draftsAfterResize(drafts, contact.rkey, "se", 0, 1), "a contact card is one row tall").toBeNull();
    expect(draftsAfterSize(drafts, contact.rkey, { w: 3, h: 1 })?.[0]?.layout).toEqual({ x: 0, y: 0, w: 3, h: 1 });
    expect(draftsAfterSize(drafts, other.rkey, { w: 5, h: 4 })?.find((d) => d.id === other.rkey)?.layout).toEqual({
      x: 0,
      y: 1,
      w: 5,
      h: 4,
    });
    expect(draftsAfterResize(drafts, other.rkey, "se", 9, 9)?.find((d) => d.id === other.rkey)?.layout).toMatchObject({
      w: 3,
      h: 4,
    });
  });
});

describe("draftsAfterSize", () => {
  test("gives the card the size its menu chose and lays out the cards it covers", () => {
    const drafts = [
      { ...openedDraft(first), layout: { x: 0, y: 0, w: 2, h: 2 } },
      { ...openedDraft(second), layout: { x: 2, y: 0, w: 2, h: 2 } },
    ];
    expect(draftsAfterSize(drafts, first.rkey, { w: 2, h: 2 })).toBeNull();
    expect(draftsAfterSize(drafts, first.rkey, { w: 3, h: 2 })?.map((draft) => [draft.id, draft.layout])).toEqual([
      [first.rkey, { x: 0, y: 0, w: 3, h: 2 }],
      [second.rkey, { x: 3, y: 0, w: 2, h: 2 }],
    ]);
  });
});

describe("draftsAfterDrag", () => {
  test("lands where the same number of Alt and arrow moves would, and is null when none moves the card", () => {
    const drafts = [
      { ...openedDraft(first), layout: { x: 0, y: 0, w: 2, h: 2 } },
      { ...openedDraft(second), layout: { x: 2, y: 0, w: 2, h: 2 } },
    ];
    expect(draftsAfterDrag(drafts, first.rkey, 0, 0)).toBeNull();
    expect(draftsAfterDrag(drafts, first.rkey, -2, -1)).toBeNull();
    const twice = draftsAfterMove(draftsAfterMove(drafts, first.rkey, "right") ?? [], first.rkey, "right");
    expect(draftsAfterDrag(drafts, first.rkey, 2, 0)).toEqual(twice);
    expect(draftsAfterDrag(drafts, first.rkey, 9, 0)?.find((draft) => draft.id === first.rkey)?.layout).toEqual({
      x: 3,
      y: 0,
      w: 2,
      h: 2,
    });
  });
});

describe("a card's items", () => {
  const links = {
    kind: "links" as const,
    title: "Elsewhere",
    items: [{ uri: "https://a.example/" }, { uri: "https://b.example/", label: "B" }],
    rkey: "3links",
    cid: "cid-l",
  };
  const changed = { kind: "links" as const, title: "Elsewhere", items: [{ uri: "https://b.example/", label: "B" }] };

  test("a card the editor changes in place opens with its content, and any other kind with none", () => {
    expect(openedDraft(links).content).toEqual({ kind: "links", title: "Elsewhere", items: links.items });
    const contact = {
      kind: "contact" as const,
      surface: "plain" as const,
      buttons: [{ type: "email" as const, address: "me@example.com" }],
      rkey: "3contact",
      cid: "cid-c",
    };
    expect(openedDraft(contact).content).toEqual({ kind: "contact", buttons: contact.buttons });
    expect(openedDraft(first).content).toBeNull();
    expect(openedDraft({ kind: "skills", items: ["Svelte"], rkey: "3s", cid: "cid-s" }).content).toEqual({
      kind: "skills",
      items: ["Svelte"],
    });
    expect(openedDraft({ kind: "code", surface: "outlined", text: "x", rkey: "3k", cid: "cid-k" }).content).toEqual({
      kind: "code",
      text: "x",
    });
    expect(
      openedDraft({ kind: "article", uri: "https://example.com/a", title: "A", rkey: "3a", cid: "cid-a" }).content,
    ).toEqual({ kind: "article", uri: "https://example.com/a", title: "A" });
    expect(
      openedDraft({ kind: "pictures", surface: "outlined", images: [], rkey: "3p", cid: "cid-p" }).content,
    ).toEqual({
      kind: "pictures",
      images: [],
    });
    expect(openedDraft({ kind: "text", text: "Hi", rkey: "3t", cid: "cid-t" }).content).toBeNull();
  });

  test("changed items go as a content entry, with the layout only when it changed", () => {
    const draft = openedDraft(links);
    expect(toSend([{ ...draft, content: { ...changed, items: [...links.items] } }])).toEqual([]);
    expect(toSend([{ ...draft, content: changed }])).toEqual([
      { id: links.rkey, rkey: links.rkey, cid: links.cid, content: changed },
    ]);
    expect(toSend([{ ...draft, content: changed, layout: full(0) }])).toEqual([
      { id: links.rkey, rkey: links.rkey, cid: links.cid, content: changed, layout: full(0), from: [null] },
    ]);
  });

  test("a card whose items and surface both changed sends both in one content entry", () => {
    const local = [{ ...openedDraft(links), content: changed, surface: "plain" as const }];
    const [entry, ...rest] = toSend(local);
    expect(rest).toEqual([]);
    expect(entry).toEqual({ id: links.rkey, rkey: links.rkey, cid: links.cid, content: changed, surface: "plain" });
    const written = { ...links, ...changed, surface: "plain" as const, cid: "cid-l2" };
    const next = draftsAfterSave([written], local, new Map([[links.rkey, entry as Sent]]), new Set());
    expect(next).toEqual([openedDraft(written)]);
    expect(toSend(next)).toEqual([]);
    // The content written but the surface not: the card changed elsewhere, so it keeps the CID it opened.
    const unstyled = { ...links, ...changed, cid: "cid-l3" };
    expect(draftsAfterSave([unstyled], local, new Map([[links.rkey, entry as Sent]]), new Set())).toEqual(local);
  });

  test("content the card holds under a new CID is taken as opened; other content keeps the opened CID", () => {
    const local = [{ ...openedDraft(links), content: changed }];
    const sent = new Map<string, Sent>([
      [links.rkey, { id: links.rkey, rkey: links.rkey, cid: links.cid, content: changed }],
    ]);
    const written = { ...links, ...changed, cid: "cid-l2" };
    expect(draftsAfterSave([written], local, sent, new Set())).toEqual([openedDraft(written)]);
    const elsewhere = { ...links, title: "Changed elsewhere", cid: "cid-l3" };
    expect(draftsAfterSave([elsewhere], local, sent, new Set())).toEqual(local);
  });
});

describe("a new card of another kind", () => {
  const kinds = ["pictures", "links", "contact", "code", "projects", "skills"] as const;

  test("starts empty at its kind's size and goes as a content entry that creates it, with its layout and surface", () => {
    const drafts = kinds.reduce<Draft[]>((all, kind) => [...all, addedDraft(all, `draft-${kind}`, kind)], []);
    expect(drafts.map((draft) => draft.content)).toEqual([
      { kind: "pictures", images: [] },
      { kind: "links", items: [] },
      { kind: "contact", buttons: [] },
      { kind: "code", text: "" },
      { kind: "projects", items: [] },
      { kind: "skills", items: [] },
    ]);
    expect(drafts.map((draft) => draft.layout && [draft.layout.w, draft.layout.h])).toEqual([
      [2, 1],
      [1, 2],
      [2, 1],
      [2, 1],
      [3, 1],
      [2, 1],
    ]);
    // A card that runs to its edge takes a framed surface; the others are filled.
    expect(drafts.map((draft) => draft.surface)).toEqual([
      "outlined",
      "filled",
      "filled",
      "outlined",
      "filled",
      "filled",
    ]);
    expect(toSend(drafts)).toEqual(
      drafts
        .filter((draft) => !emptyPictures(draft))
        .map(({ id, key, content, layout, surface }) => ({ id, rkey: "", cid: "", key, content, layout, surface })),
    );
  });

  test("a new pictures card goes only once it holds a picture", () => {
    const card = addedDraft([], "draft-p", "pictures");
    expect(emptyPictures(card)).toBe(true);
    expect(edited(card)).toBe(true);
    expect(toSend([card])).toEqual([]);
    const image = { image: { uri: "at://did:plc:a/sh.unset.embed.image/3jzfcijpj2z2a", cid: "bafy" }, alt: "" };
    const filled = { ...card, content: { kind: "pictures" as const, images: [image] } };
    expect(emptyPictures(filled)).toBe(false);
    expect(toSend([filled]).map((entry) => entry.id)).toEqual(["draft-p"]);
  });

  test("an article goes only once its form has given it an address and a title", () => {
    const article = addedDraft([], "draft-a", "article");
    expect(article.content).toEqual({ kind: "article", uri: "", title: "" });
    expect(unfinished(article)).toBe(true);
    expect(toSend([article])).toEqual([]);
    const done = {
      ...article,
      content: { kind: "article" as const, uri: "https://a.example/post", title: "On bridges" },
    };
    expect(unfinished(done)).toBe(false);
    expect(toSend([done])).toEqual([
      {
        id: "draft-a",
        rkey: "",
        cid: "",
        key: article.key,
        content: done.content,
        layout: { x: 0, y: 0, w: 3, h: 1 },
        surface: "filled",
      },
    ]);
  });

  test("takes the rkey and CID the answer gives its entry, when that card holds what it sent", () => {
    const one = addedDraft([], "draft-1", "links");
    const two = addedDraft([one], "draft-2", "links");
    const sent = new Map(toSend([one, two]).map((entry) => [entry.id, entry]));
    // Both hold an empty list: only the answer tells them apart.
    const cards: OwnedCard[] = [
      { kind: "links", items: [], rkey: "3l1", cid: "cid-1", layout: { x: 0, y: 0, w: 1, h: 2 } },
      { kind: "links", items: [], rkey: "3l2", cid: "cid-2", layout: { x: 1, y: 0, w: 1, h: 2 } },
    ];
    const saved = [
      { rkey: "3l2", cid: "cid-2", index: 1 },
      { rkey: "3l1", cid: "cid-1", index: 0 },
    ];
    const drafts = draftsAfterSave(cards, [one, two], sent, new Set(), saved);
    expect(drafts.map(({ id, rkey, cid }) => [id, rkey, cid])).toEqual([
      ["draft-1", "3l1", "cid-1"],
      ["draft-2", "3l2", "cid-2"],
    ]);
    expect(toSend(drafts)).toEqual([]);
  });

  test("an unconfirmed identity is not adopted when its card holds something else", () => {
    const skills = addedDraft([], "draft-1", "skills");
    const sent = new Map(toSend([skills]).map((entry) => [entry.id, entry]));
    const other: OwnedCard = { kind: "skills", items: ["Rust"], rkey: "3s1", cid: "cid-1" };
    const answer = [{ rkey: "3s1", index: 0 }];
    expect(draftsAfterSave([other], [skills], sent, new Set(), answer)).toEqual([skills, openedDraft(other)]);
  });

  test("is a change to save, and a reload keeps it", () => {
    const code = addedDraft([], "draft-1", "code");
    expect(draftsAfterReload([first], [code])).toEqual([code, openedDraft(first)]);
  });
});

describe("after a save that did not confirm its new cards", () => {
  const sentOf = (drafts: readonly Draft[]) => new Map(toSend(drafts).map((entry) => [entry.id, entry]));

  const skillsHolding = (draft: Draft, cid: string, ...items: string[]): OwnedCard => ({
    kind: "skills",
    items,
    rkey: draft.key,
    cid,
  });

  test("a new card takes the card at its key, and keeps what was changed since", () => {
    const skills = { ...addedDraft([], "draft-1", "skills"), content: { kind: "skills" as const, items: ["Go"] } };
    const now = { ...skills, content: { kind: "skills" as const, items: ["Go", "Rust"] } };
    const cards = [skillsHolding(skills, "cid-1", "Go")];
    const drafts = draftsAfterSave(cards, [now], sentOf([skills]), new Set());
    expect(drafts.map(({ id, rkey, cid }) => [id, rkey, cid])).toEqual([["draft-1", skills.key, "cid-1"]]);
    expect(toSend(drafts)).toMatchObject([{ rkey: skills.key, cid: "cid-1", content: { items: ["Go", "Rust"] } }]);
  });

  test("a card that only holds the same is another card, however many there are", () => {
    const links = addedDraft([], "draft-1", "links");
    const card: OwnedCard = { kind: "links", items: [], rkey: "3l1", cid: "cid-1" };
    const drafts = draftsAfterSave([card], [links], sentOf([links]), new Set());
    expect(drafts).toEqual([links, openedDraft(card)]);
  });

  test("a card at its key that was changed elsewhere, or that it did not make, is never taken nor written over", () => {
    const skills = { ...addedDraft([], "draft-1", "skills"), content: { kind: "skills" as const, items: ["Go"] } };
    const theirs = [
      skillsHolding(skills, "cid-9", "Go", "Theirs"),
      { ...skillsHolding(skills, "cid-9", "Go"), surface: "plain" as const },
      { kind: "text" as const, rkey: skills.key, cid: "cid-9", text: "Theirs" },
    ];
    for (const card of theirs) {
      const drafts = draftsAfterSave([card], [skills], sentOf([skills]), new Set());
      // Sent again as a create, which the API answers as a conflict; a reload leaves it so.
      for (const next of [drafts, draftsAfterReload([card], drafts)]) {
        expect(toSend(next)).toMatchObject([{ rkey: "", cid: "", key: skills.key }]);
      }
      // Removed here, that card is the page's own: it shows, and is not deleted.
      expect(draftsAfterSave([card], [], sentOf([skills]), new Set())).toEqual([openedDraft(card)]);
    }
  });

  test("a new card removed since is marked for the next save to delete once the page shows it was made", () => {
    const skills = { ...addedDraft([], "draft-1", "skills"), content: { kind: "skills" as const, items: ["Go"] } };
    const card = skillsHolding(skills, "cid-1", "Go");
    const drafts = draftsAfterSave([card], [], sentOf([skills]), new Set());
    expect(shown(drafts)).toEqual([]);
    expect(toSend(drafts)).toEqual([{ id: "draft-1", rkey: skills.key, cid: "cid-1", delete: true }]);
    expect(draftsAfterSave([], [], sentOf([skills]), new Set())).toEqual([]);
  });

  test("a mix the save partly refused: each written card is taken, each refused one stays new", () => {
    const text = { ...addedDraft([], "draft-1"), text: "Hello" };
    const links = addedDraft([text], "draft-2", "links");
    const code = { ...addedDraft([text, links], "draft-3", "code"), content: { kind: "code" as const, text: "a" } };
    const words = { ...addedDraft([text, links, code], "draft-4"), text: "Refused" };
    const local = [text, links, code, words];
    const sent = sentOf(local);
    expect([...sent.keys()]).toEqual(["draft-1", "draft-2", "draft-3", "draft-4"]);
    const cards: OwnedCard[] = [
      { kind: "text", text: "Hello", rkey: "3t1", cid: "cid-t" },
      { kind: "code", surface: "outlined", text: "a", rkey: "3c1", cid: "cid-c" },
    ];
    // The links card (1) and the second text card (3) were refused; the answer names the code card by its place.
    const drafts = draftsAfterSave(cards, local, sent, new Set(), [
      { rkey: "3t1", index: 0 },
      { rkey: "3c1", index: 2 },
    ]);
    expect(drafts.map(({ id, rkey }) => [id, rkey])).toEqual([
      ["draft-1", "3t1"],
      ["draft-2", ""],
      ["draft-3", "3c1"],
      ["draft-4", ""],
    ]);
    // Only the refused ones are created again.
    expect(
      toSend(drafts)
        .filter(({ rkey }) => rkey === "")
        .map(({ id }) => id),
    ).toEqual(["draft-2", "draft-4"]);
  });

  test("an answer's index counts a delete ahead of a create in the request's order", () => {
    const old = { ...openedDraft({ ...first, layout: full(0) }), deleted: true };
    const links = addedDraft([], "draft-1", "links");
    const local = [old, links];
    const sent = new Map(toSend(local).map((entry) => [entry.id, entry]));
    expect(
      [...sent.values()].map((entry) => ("delete" in entry ? "delete" : "content" in entry ? "content" : "")),
    ).toEqual(["delete", "content"]);
    const cards: OwnedCard[] = [
      { kind: "links", items: [], rkey: "3l1", cid: "cid-1" },
      { kind: "links", items: [], rkey: "3l2", cid: "cid-2" },
    ];
    const drafts = draftsAfterSave(cards, local, sent, new Set([first.rkey]), [{ rkey: "3l2", index: 1 }]);
    expect(drafts.map(({ id, rkey }) => [id, rkey])).toEqual([
      ["draft-1", "3l2"],
      [cards[0]?.rkey, "3l1"],
    ]);
  });
});

describe("draftsAfterDiscard", () => {
  test("puts saved cards back as they opened and drops every card not saved yet", () => {
    const saved = {
      ...openedDraft({ ...first, layout: full(0) }),
      text: "Changed",
      surface: "plain" as const,
      deleted: true,
    };
    const links = addedDraft([saved], "draft-1", "links");
    const text = { ...addedDraft([saved, links], "draft-2"), text: "New" };
    const drafts = draftsAfterDiscard([saved, links, text], []);
    expect(drafts).toEqual([openedDraft({ ...first, layout: full(0) })]);
    expect(drafts.some(edited)).toBe(false);
    expect(toSend(drafts)).toEqual([]);
  });

  test("puts cards that have no place of their own back in the order they opened in", () => {
    const opened = openedDrafts([first, second]);
    const moved = draftsAfterMove(opened, second.rkey, "up") ?? [];
    expect(moved.map((draft) => draft.id)).toEqual([second.rkey, first.rkey]);
    const drafts = draftsAfterDiscard(moved, [first, second]);
    expect(drafts).toEqual(opened);
    expect(toSend(drafts)).toEqual([]);
  });

  test("is empty when no card was saved, so the page starts again from a new text card", () => {
    expect(draftsAfterDiscard([addedDraft([], "draft-1", "code")], [])).toEqual([]);
  });
});

test("an article without an address and a title is not a change yet", () => {
  const article = addedDraft([], "draft-1", "article");
  expect(edited(article)).toBe(false);
  expect(edited({ ...article, content: { kind: "article", uri: "https://a.example/", title: "A" } })).toBe(true);
});

describe("a picture added as a draft", () => {
  const DRAFT = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";
  const OTHER = "1b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6c";
  const kept = { image: { uri: "at://did:plc:me/sh.unset.image/a", cid: "bafy-a" }, alt: "A bridge" };
  const published = { uri: "at://did:plc:me/sh.unset.image/b", cid: "bafy-b" };
  const pictures = {
    kind: "pictures" as const,
    surface: "outlined" as const,
    images: [kept],
    rkey: "3pics",
    cid: "cid-p1",
  };
  const withDraft = { kind: "pictures" as const, images: [kept, { draft: DRAFT, alt: "The tide" }] };
  const sentFor = (rkey: string, cid: string, content: Draft["content"] & object): Map<string, Sent> =>
    new Map([[rkey, { id: rkey, rkey, cid, content }]]);

  test("goes as a content entry naming its draft", () => {
    const local = [{ ...openedDraft(pictures), content: withDraft }];
    expect(toSend(local)).toEqual([{ id: pictures.rkey, rkey: pictures.rkey, cid: pictures.cid, content: withDraft }]);
  });

  test("once saved, names the library image it became, so the next save sends nothing", () => {
    const local = [{ ...openedDraft(pictures), content: withDraft }];
    const written = { ...pictures, cid: "cid-p2", images: [kept, { image: published, alt: "The tide" }] };
    const next = draftsAfterSave([written], local, sentFor(pictures.rkey, pictures.cid, withDraft), new Set());
    expect(next).toEqual([openedDraft(written)]);
    expect(toSend(next)).toEqual([]);
  });

  test("described again while the save was out, keeps the new description on the published image", () => {
    const local = [
      { ...openedDraft(pictures), content: { ...withDraft, images: [kept, { draft: DRAFT, alt: "Low tide" }] } },
    ];
    const written = { ...pictures, cid: "cid-p2", images: [kept, { image: published, alt: "The tide" }] };
    const [next] = draftsAfterSave([written], local, sentFor(pictures.rkey, pictures.cid, withDraft), new Set());
    expect(next?.cid).toBe("cid-p2");
    expect(next?.content).toEqual({ kind: "pictures", images: [kept, { image: published, alt: "Low tide" }] });
    expect(toSend(next === undefined ? [] : [next])).toEqual([
      {
        id: pictures.rkey,
        rkey: pictures.rkey,
        cid: "cid-p2",
        content: { kind: "pictures", images: [kept, { image: published, alt: "Low tide" }] },
      },
    ]);
  });

  test("not written (refused, an expired draft), stays a draft on the CID it opened", () => {
    const local = [{ ...openedDraft(pictures), content: withDraft }];
    const next = draftsAfterSave([pictures], local, sentFor(pictures.rkey, pictures.cid, withDraft), new Set());
    expect(next).toEqual(local);
  });

  test("a card that holds other pictures than were sent was changed elsewhere, and keeps the CID it opened", () => {
    const local = [{ ...openedDraft(pictures), content: withDraft }];
    const elsewhere = { ...pictures, cid: "cid-p3", images: [kept, { image: published, alt: "Something else" }] };
    expect(draftsAfterSave([elsewhere], local, sentFor(pictures.rkey, pictures.cid, withDraft), new Set())).toEqual(
      local,
    );
  });

  test("on a new card, takes the card the answer names and its library images", () => {
    const added = {
      ...addedDraft([], "draft-p", "pictures"),
      content: {
        kind: "pictures" as const,
        images: [
          { draft: DRAFT, alt: "" },
          { draft: OTHER, alt: "Dunes" },
        ],
      },
    };
    const sent = new Map(toSend([added]).map((entry) => [entry.id, entry]));
    const other = { uri: "at://did:plc:me/sh.unset.image/c", cid: "bafy-c" };
    const card: OwnedCard = {
      kind: "pictures",
      surface: "outlined",
      images: [
        { image: published, alt: "" },
        { image: other, alt: "Dunes" },
      ],
      rkey: "3newp",
      cid: "cid-n1",
      layout: { x: 0, y: 0, w: 2, h: 1 },
    };
    const [next] = draftsAfterSave([card], [added], sent, new Set(), [{ rkey: "3newp", index: 0 }]);
    expect(next?.rkey).toBe("3newp");
    expect(next?.content).toEqual({
      kind: "pictures",
      images: [
        { image: published, alt: "" },
        { image: other, alt: "Dunes" },
      ],
    });
    expect(next === undefined ? [] : toSend([next])).toEqual([]);
  });

  test("as a project's picture or an article's cover, becomes its library image once saved", () => {
    const projects = {
      kind: "projects" as const,
      items: [{ title: "Bridge" }, { title: "Tower" }],
      rkey: "3proj",
      cid: "cid-j1",
    };
    const sentProjects = {
      kind: "projects" as const,
      items: [{ title: "Bridge", image: { draft: DRAFT, alt: "Steel" } }, { title: "Tower" }],
    };
    const writtenProjects = {
      ...projects,
      cid: "cid-j2",
      items: [{ title: "Bridge", image: { image: published, alt: "Steel" } }, { title: "Tower" }],
    };
    expect(
      draftsAfterSave(
        [writtenProjects],
        [{ ...openedDraft(projects), content: sentProjects }],
        sentFor(projects.rkey, projects.cid, sentProjects),
        new Set(),
      ),
    ).toEqual([openedDraft(writtenProjects)]);

    const article = {
      kind: "article" as const,
      uri: "https://a.example/post",
      title: "On bridges",
      rkey: "3art",
      cid: "cid-r1",
    };
    const sentArticle = {
      kind: "article" as const,
      uri: article.uri,
      title: article.title,
      cover: { draft: DRAFT, alt: "" },
    };
    const writtenArticle = { ...article, cid: "cid-r2", cover: { image: published, alt: "" } };
    expect(
      draftsAfterSave(
        [writtenArticle],
        [{ ...openedDraft(article), content: sentArticle }],
        sentFor(article.rkey, article.cid, sentArticle),
        new Set(),
      ),
    ).toEqual([openedDraft(writtenArticle)]);
  });
});

describe("retrying incomplete audience publication", () => {
  test("a confirmed create keeps its identity even when the following reload returns no card", () => {
    const local = [{ ...addedDraft([], "draft-1", "text"), text: "Already committed" }];
    const sent = new Map(toSend(local).map((entry) => [entry.id, entry]));
    const reconciled = draftsAfterSave([], local, sent, new Set(), [{ rkey: "3saved", cid: "cid-saved", index: 0 }]);
    expect(reconciled.map(({ rkey, cid }) => [rkey, cid])).toEqual([["3saved", "cid-saved"]]);
    expect(toSend(reconciled).some((entry) => entry.rkey === "")).toBe(false);
  });

  test("a confirmed create preserves words typed during the request on its saved identity", () => {
    const original = { ...addedDraft([], "draft-1", "text"), text: "Committed" };
    const sent = new Map(toSend([original]).map((entry) => [entry.id, entry]));
    const local = [{ ...original, text: "Committed, then more" }];
    const reconciled = draftsAfterSave([], local, sent, new Set(), [{ rkey: "3saved", cid: "cid-saved", index: 0 }]);
    expect(reconciled[0]).toMatchObject({ rkey: "3saved", cid: "cid-saved", text: "Committed, then more" });
    const retry = toSend(reconciled);
    expect(retry).toHaveLength(1);
    expect(retry[0]).toMatchObject({ rkey: "3saved", cid: "cid-saved", text: "Committed, then more" });
  });
});

test("two identical new text cards keep their distinct confirmed IDs after a partial reload", () => {
  const one = { ...addedDraft([], "draft-a", "text"), text: "Same words" };
  const two = { ...addedDraft([one], "draft-b", "text"), text: "Same words" };
  const local = [one, two];
  const sent = new Map(toSend(local).map((entry) => [entry.id, entry]));
  const second: OwnedCard = { kind: "text", rkey: "3b", cid: "cid-b", text: "Same words" };
  const result = draftsAfterSave([second], local, sent, new Set(), [
    { rkey: "3a", cid: "cid-a", index: 0 },
    { rkey: "3b", cid: "cid-b", index: 1 },
  ]);
  expect(result.map(({ id, rkey, cid }) => [id, rkey, cid])).toEqual([
    ["draft-a", "3a", "cid-a"],
    ["draft-b", "3b", "cid-b"],
  ]);
  expect(toSend(result).some((entry) => entry.rkey === "")).toBe(false);
});

test("an unconfirmed same-text draft cannot consume another draft's confirmed identity", () => {
  const one = { ...addedDraft([], "draft-a", "text"), text: "Same words" };
  const two = { ...addedDraft([one], "draft-b", "text"), text: "Same words" };
  const local = [two, one];
  const sent = new Map(toSend(local).map((entry) => [entry.id, entry]));
  const confirmedIndex = [...sent.keys()].indexOf("draft-a");
  const first: OwnedCard = { kind: "text", rkey: "3a", cid: "cid-a", text: "Same words" };
  const result = draftsAfterSave([first], local, sent, new Set(), [
    { rkey: "3a", cid: "cid-a", index: confirmedIndex },
  ]);
  expect(result.find(({ id }) => id === "draft-a")).toMatchObject({ rkey: "3a", cid: "cid-a" });
  expect(result.find(({ id }) => id === "draft-b")).toMatchObject({ rkey: "", cid: "" });
  expect(result.filter(({ rkey }) => rkey === "3a")).toHaveLength(1);
});

test("confirmed identity survives a changed reload while the member's edited content stays local", () => {
  const skills = { ...addedDraft([], "draft-1", "skills"), content: { kind: "skills" as const, items: ["Go"] } };
  const sent = new Map(toSend([skills]).map((entry) => [entry.id, entry]));
  const other: OwnedCard = { kind: "skills", items: ["Rust"], rkey: "3s1", cid: "cid-newer" };
  const result = draftsAfterSave([other], [skills], sent, new Set(), [{ rkey: "3s1", cid: "cid-saved", index: 0 }]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ rkey: "3s1", cid: "cid-saved", content: { kind: "skills", items: ["Go"] } });
  expect(toSend(result)[0]).toMatchObject({ rkey: "3s1", cid: "cid-saved" });
});

describe("the pictures a text card shows", () => {
  const uri = (key: string) => `at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.embed.image/${key}`;
  const shows = (key: string, cid: string, more: Partial<typeof first> = {}) => {
    const words = `![A shore](${uri(key)})`;
    return { ...first, text: words, ...more, images: [{ image: { uri: uri(key), cid }, alt: "A shore" }] };
  };
  const picture = (key: string, cid: string) => ({ uri: uri(key), cid });
  const sentFor = (drafts: readonly Draft[]) =>
    toSend(drafts).map((each) => ("pictures" in each ? each.pictures : null));

  test("go with the words that show them, at the version they had when the card was read, after it lost them too", () => {
    const card = shows("a", "one");
    const opened = openedDraft(card);
    const edit = { ...opened, text: `${card.text} and more` };
    expect(sentFor([edit])).toEqual([[picture("a", "one")]]);
    expect(sentFor([{ ...opened, text: "Only words" }])).toEqual([null]);
    // Saved without it, then put back.
    const without = { ...first, cid: "cid-a2", text: "Only words" };
    const saving = [{ ...opened, text: "Only words" }];
    const [saved] = after([without], saving, new Map(toSend(saving).map((each) => [each.id, each])));
    const [reloaded] = draftsAfterReload([{ ...without, cid: "cid-a3" }], [saved as Draft]);
    for (const draft of [saved, reloaded]) {
      expect(draft?.opened).toBe("Only words");
      expect(sentFor([{ ...(draft as Draft), text: card.text }])).toEqual([[picture("a", "one")]]);
    }
    // Deleted, and undone while the delete was out: a new card with its words.
    const gone = new Map<string, Sent>([
      [first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, delete: true }],
    ]);
    expect(sentFor(draftsAfterSave([], [opened], gone, new Set([first.rkey])))).toEqual([[picture("a", "one")]]);
  });

  test("have the version last read, and in words moved to another card the one that card had", () => {
    const [seen] = draftsAfterReload([shows("a", "two", { cid: "cid-a2" })], [openedDraft(shows("a", "one"))]);
    expect(sentFor([{ ...(seen as Draft), text: `![x](${uri("a")})!` }])).toEqual([[picture("a", "two")]]);
    const other = { ...openedDraft(second), text: `![x](${uri("a")})` };
    expect(sentFor([openedDraft(shows("a", "one")), other])).toEqual([[picture("a", "one")]]);
    // Two cards that had different ones under the address: nobody can say which is meant.
    const third = openedDraft(shows("a", "two", { rkey: "3jzfcijpj2z2c" }));
    expect(sentFor([openedDraft(shows("a", "one")), third, other])).toEqual([null]);
  });
});
