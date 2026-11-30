import { describe, expect, test } from "vitest";
import { type Draft, draftsAfterReload, draftsAfterSave, openedDraft, saveBytes } from "./drafts.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";

const first = { rkey: "3jzfcijpj2z2a", cid: "cid-a1", text: "A day on the coast." };
const second = { rkey: "3jzfcijpj2z2b", cid: "cid-b1", text: "The tide." };

describe("draftsAfterSave", () => {
  test("a saved card takes the reloaded CID and is no longer changed", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "The light goes." }, openedDraft(second)];
    const drafts = draftsAfterSave(
      [{ ...first, cid: "cid-a2", text: "The light goes." }, second],
      local,
      new Map([[first.rkey, "The light goes."]]),
    );
    expect(drafts).toEqual([
      { id: first.rkey, rkey: first.rkey, cid: "cid-a2", opened: "The light goes.", text: "The light goes." },
      openedDraft(second),
    ]);
  });

  test("a new card takes the rkey of the card that holds its words, never another card's", () => {
    const local: Draft[] = [
      { id: "draft-1", rkey: "", cid: "", opened: "", text: "One" },
      { id: "draft-2", rkey: "", cid: "", opened: "", text: "Two" },
    ];
    const drafts = draftsAfterSave(
      [
        { rkey: "3new2", cid: "cid-2", text: "Two" },
        { rkey: "3new1", cid: "cid-1", text: "One" },
      ],
      local,
      new Map([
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
      { id: "draft-1", rkey: "", cid: "", opened: "", text: "Refused new card" },
      { id: "draft-2", rkey: "", cid: "", opened: "", text: "Not sent yet" },
    ];
    const drafts = draftsAfterSave(
      [first],
      local,
      new Map([
        [first.rkey, "Refused words"],
        ["draft-1", "Refused new card"],
      ]),
    );
    expect(drafts).toEqual(local);
  });

  test("a card changed elsewhere keeps the draft's words on the CID it opened, so the next save conflicts", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "Mine" }];
    const drafts = draftsAfterSave(
      [{ ...first, cid: "cid-a9", text: "Theirs" }],
      local,
      new Map([[first.rkey, "Mine"]]),
    );
    expect(drafts).toEqual(local);
  });

  test("words typed while the save was out stay unsaved on the new CID", () => {
    const local: Draft[] = [{ ...openedDraft(first), text: "Sent, then more" }];
    const drafts = draftsAfterSave([{ ...first, cid: "cid-a2", text: "Sent" }], local, new Map([[first.rkey, "Sent"]]));
    expect(drafts).toEqual([{ ...openedDraft(first), cid: "cid-a2", opened: "Sent", text: "Sent, then more" }]);
  });

  test("an unedited card follows the reload, and a card made elsewhere is added", () => {
    const made = { rkey: "3other", cid: "cid-o", text: "From another device" };
    const drafts = draftsAfterSave(
      [{ ...first, cid: "cid-a5", text: "Edited elsewhere" }, made],
      [openedDraft(first)],
      new Map(),
    );
    expect(drafts).toEqual([
      { ...openedDraft({ ...first, cid: "cid-a5", text: "Edited elsewhere" }) },
      openedDraft(made),
    ]);
  });

  // Why the page holds the public preview back while a save is out: answered against the preview's reload, which
  // holds no cards, a new card gets no rkey, and a reload cannot tell the card it made from another one.
  test("a save answered against an empty reload leaves a new card without its rkey", () => {
    const local: Draft[] = [{ id: "draft-1", rkey: "", cid: "", opened: "", text: "New" }];
    expect(draftsAfterSave([], local, new Map([["draft-1", "New"]]))).toEqual(local);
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
      { id: "draft-0", rkey: "", cid: "", opened: "", text: "A new card" },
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
    expect(draftsAfterReload([first], [{ id: "draft-0", rkey: "", cid: "", opened: "", text: "" }])).toEqual([
      openedDraft(first),
    ]);
  });

  test("reloading after a reconciled save adds nothing twice", () => {
    const saved = [{ rkey: "3new", cid: "cid-n", text: "New" }, first];
    const local: Draft[] = [
      openedDraft(first),
      { id: "draft-1", rkey: "3new", cid: "cid-n", opened: "New", text: "New" },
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
