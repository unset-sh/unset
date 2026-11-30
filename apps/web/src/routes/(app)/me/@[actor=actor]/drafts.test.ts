import { describe, expect, test } from "vitest";
import { layoutField } from "#lib/page-grid.ts";
import {
  type Draft,
  draftsAfterReload,
  draftsAfterSave,
  layoutsAfterMove,
  newDraft,
  openedDraft,
  type SavedCard,
  type Sent,
  saveBytes,
  toSend,
} from "./drafts.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";

/** What a save sent: each draft's words, by draft id. */
const sentAs = (words: readonly (readonly [string, string])[]): Map<string, Sent> =>
  new Map(words.map(([id, text]) => [id, { id, rkey: "", cid: "", text }]));
/** draftsAfterSave for a save that deleted nothing. */
const after = (cards: readonly SavedCard[], local: readonly Draft[], sent: ReadonlyMap<string, Sent>) =>
  draftsAfterSave(cards, local, sent, new Set());

const first = { rkey: "3jzfcijpj2z2a", cid: "cid-a1", text: "A day on the coast." };
const second = { rkey: "3jzfcijpj2z2b", cid: "cid-b1", text: "The tide." };

describe("draftsAfterSave", () => {
  test("a saved card takes the reloaded CID and is no longer changed", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "The light goes." }, openedDraft(second)];
    const drafts = after(
      [{ ...first, cid: "cid-a2", text: "The light goes." }, second],
      local,
      sentAs([[first.rkey, "The light goes."]]),
    );
    expect(drafts).toEqual([
      { ...openedDraft(first), cid: "cid-a2", opened: "The light goes.", text: "The light goes." },
      openedDraft(second),
    ]);
  });

  test("a new card takes the rkey of the card that holds its words, never another card's", () => {
    const local: Draft[] = [
      { ...newDraft("draft-1"), text: "One" },
      { ...newDraft("draft-2"), text: "Two" },
    ];
    const drafts = after(
      [
        { rkey: "3new2", cid: "cid-2", text: "Two" },
        { rkey: "3new1", cid: "cid-1", text: "One" },
      ],
      local,
      sentAs([
        ["draft-1", "One"],
        ["draft-2", "Two"],
      ]),
    );
    expect(drafts.map((draft) => [draft.id, draft.rkey, draft.cid, draft.opened === draft.text])).toEqual([
      ["draft-1", "3new1", "cid-1", true],
      ["draft-2", "3new2", "cid-2", true],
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
    expect(drafts).toEqual([{ ...openedDraft(first), cid: "cid-a2", opened: "Sent", text: "Sent, then more" }]);
  });

  test("an unedited card follows the reload, and a card made elsewhere is added", () => {
    const made = { rkey: "3other", cid: "cid-o", text: "From another device" };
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

  // Why the page holds the public preview back while a save is out: answered against the preview's reload, which
  // holds no cards, a new card gets no rkey, and a reload cannot tell the card it made from another one.
  test("a save answered against an empty reload leaves a new card without its rkey", () => {
    const local: Draft[] = [{ ...newDraft("draft-1"), text: "New" }];
    expect(after([], local, sentAs([["draft-1", "New"]]))).toEqual(local);
    expect(draftsAfterReload([{ rkey: "3new", cid: "cid-n", text: "New" }], local)).toEqual([
      local[0],
      openedDraft({ rkey: "3new", cid: "cid-n", text: "New" }),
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
    const saved = [{ rkey: "3new", cid: "cid-n", text: "New" }, first];
    const local: Draft[] = [
      openedDraft(first),
      { ...openedDraft({ rkey: "3new", cid: "cid-n", text: "New" }), id: "draft-1" },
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

const full = (y: number) => ({ x: 0, y, w: 5, h: 1 });

describe("toSend", () => {
  test("only what changed goes, with a layout or surface only when it changed", () => {
    const drafts: Draft[] = [
      { ...openedDraft(first), text: "New words" },
      { ...openedDraft(second), surface: "outlined" },
      openedDraft({ rkey: "3same", cid: "cid-s", text: "Same" }),
      { ...newDraft("draft-1"), text: "Fresh" },
      newDraft("draft-2"),
    ];
    expect(toSend(drafts)).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, text: "New words" },
      { id: second.rkey, rkey: second.rkey, cid: second.cid, text: second.text, surface: "outlined" },
      { id: "draft-1", rkey: "", cid: "", text: "Fresh" },
    ]);
  });

  test("a deleted card goes as a delete, and a deleted card with edits sends nothing else", () => {
    expect(toSend([{ ...openedDraft(first), text: "Edited", deleted: true }, openedDraft(second)])).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, delete: true },
    ]);
  });

  test("once a card moves, every card goes in the order the page shows them, with the layouts that changed", () => {
    const drafts = [openedDraft(first), openedDraft(second)];
    for (const draft of drafts) draft.layout = layoutsAfterMove(drafts, second.rkey, "up")?.get(draft.id) ?? null;
    const sent = toSend(drafts);
    expect(sent.map((entry) => entry.rkey)).toEqual([second.rkey, first.rkey]);
    expect(sent).toEqual([
      { id: second.rkey, rkey: second.rkey, cid: second.cid, text: second.text, layout: full(0) },
      { id: first.rkey, rkey: first.rkey, cid: first.cid, text: first.text, layout: full(1) },
    ]);
  });

  test("a removed layout goes as null, which the form carries as none", () => {
    const draft = { ...openedDraft({ ...first, layout: full(0) }), layout: null };
    expect(toSend([draft])).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: first.cid, text: first.text, layout: null },
    ]);
    expect(layoutField(null)).toBe("none");
  });

  test("an empty card is not sent, even when cards moved", () => {
    const drafts = [{ ...openedDraft(first), text: "  " }, openedDraft(second)];
    for (const draft of drafts) draft.layout = layoutsAfterMove(drafts, second.rkey, "up")?.get(draft.id) ?? null;
    expect(toSend(drafts).map((entry) => entry.rkey)).toEqual([second.rkey]);
  });
});

describe("layoutsAfterMove", () => {
  test("gives every card the place it is drawn at, and null for a move that changes nothing", () => {
    const drafts = [openedDraft(first), openedDraft(second)];
    expect(layoutsAfterMove(drafts, first.rkey, "up")).toBeNull();
    expect(layoutsAfterMove(drafts, "missing", "down")).toBeNull();
    expect(layoutsAfterMove(drafts, first.rkey, "narrower")).toEqual(
      new Map([
        [first.rkey, { x: 0, y: 0, w: 4, h: 1 }],
        [second.rkey, full(1)],
      ]),
    );
  });
});

describe("draftsAfterSave with deletes, layouts and surfaces", () => {
  test("a delete the answer names leaves the page; one it does not name stays marked", () => {
    const local = [
      { ...openedDraft(first), deleted: true },
      { ...openedDraft(second), deleted: true },
    ];
    const sent = new Map<string, Sent>(
      local.map((draft) => [draft.id, { id: draft.id, rkey: draft.rkey, cid: draft.cid, delete: true }]),
    );
    expect(draftsAfterSave([second], local, sent, new Set([first.rkey]))).toEqual([local[1]]);
  });

  test("a layout the page now holds is taken as opened, though the card's CID did not change", () => {
    const local = [{ ...openedDraft(first), layout: full(1) }];
    const sent = new Map<string, Sent>([
      [first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, text: first.text, layout: full(1) }],
    ]);
    expect(draftsAfterSave([{ ...first, layout: full(1) }], local, sent, new Set())).toEqual([
      { ...openedDraft({ ...first, layout: full(1) }) },
    ]);
  });

  test("a layout the page does not hold stays unsaved", () => {
    const local = [{ ...openedDraft(first), layout: full(1) }];
    const sent = new Map<string, Sent>([
      [first.rkey, { id: first.rkey, rkey: first.rkey, cid: first.cid, text: first.text, layout: full(1) }],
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
