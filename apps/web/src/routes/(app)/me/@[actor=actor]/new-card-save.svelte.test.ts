// A new card whose save was written but never answered: it is one card however often it is sent, and one removed in the
// meantime does not come back. The page is real; SvelteKit's form submission is stood in for, with a store that keeps
// what each save sent the way PATCH /me/page/documents does.
import { cardVisibility, narrows, type Visibility } from "@unset-sh/authz/visibility";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { pendingSave } from "#lib/shell/unsaved.ts";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" }, route: {} },
}));

type Layout = { x: number; y: number; w: number; h: number };
type Body = { kind: "skills"; items: string[] } | { kind: "text"; text: string };
type Card = Body & { rkey: string; cid: string; layout?: Layout | undefined; visibility?: Visibility | undefined };
type Entry = Pick<Card, "rkey" | "cid" | "layout"> & { op: string; key: string; audience: string; body: Body };
const server = vi.hoisted(() => ({
  submit: (_: FormData): Promise<unknown> => Promise.reject(new Error("no server")),
}));
vi.mock("$app/forms", () => ({
  enhance: (form: HTMLFormElement, submit: import("$app/forms").SubmitFunction) => {
    const send = async (event: SubmitEvent) => {
      event.preventDefault();
      const formData = new FormData(form);
      let cancelled = false;
      const done = await submit({ formData, cancel: () => (cancelled = true) } as never);
      if (!cancelled) await done?.((await server.submit(formData)) as never);
    };
    const listener = (event: SubmitEvent) => void send(event);
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
}));

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const dataNow = () => ({
  profile: { did: DID, handle: "ada.unset.test" },
  name: "Ada",
  cards: [...store.values()].map((card) => ({ ...card })),
  publicCards: [],
  noPage,
  pageGone,
  ...left,
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: level,
  style: null,
});

/** The cards as stored, by record key. */
let store: Map<string, Card>;
/** Who may see the page, as stored: another window can change it, or a card's own level, at any time. */
let level: Visibility;
let sent: Entry[][];
/** Whether the member has no page yet, and what each save said of that. */
let noPage: boolean;
/** Whether the page was deleted elsewhere: it takes no card. */
let pageGone: boolean;
let firstPages: boolean[];
/** Pictures left public, as the store says it to each save and each read of the page. */
let left: { picturesPublic?: true; picturesStay?: "listed" };
let version: number;
/**
 * What becomes of the next saves, in order: answered (the default); written with the answer lost; written once the
 * test lets go, the answer lost then (`hold`) or long before (`late`); the first card written and the answer lost;
 * written, with an answer that only says it may have been; or lost on its way there (`drop`).
 */
let fates: ("answer" | "lose" | "hold" | "late" | "part" | "unconfirmed" | "drop")[];
let release: () => void;
/** Whether the page can be read again: after a save, a failed read leaves the editor with the cards it had. */
let readable: boolean;
/** The write that is running: the page takes one at a time, so the next waits for it. */
let writing: Promise<unknown>;
let view: ReturnType<typeof render>;

const layoutOf = (field: string): Layout | undefined => {
  const [x, y, w, h] = field.split(",").map(Number);
  return h === undefined ? undefined : ({ x, y, w, h } as Layout);
};
const entriesOf = (form: FormData): Entry[] => {
  const column = (name: string) => form.getAll(name) as string[];
  return column("rkey").map((rkey, at) => ({
    op: column("op")[at] ?? "",
    rkey,
    cid: column("cid")[at] ?? "",
    key: column("key")[at] ?? "",
    audience: column("audience")[at] ?? "",
    body: (JSON.parse(column("content")[at] || "null") as Body | null) ?? {
      kind: "text",
      text: column("text")[at] ?? "",
    },
    layout: layoutOf(column("layout")[at] ?? ""),
  }));
};

/** Writes a save as the API does: a create at its key, or at a new one when it names none; never over another card. */
function write(entries: readonly Entry[]) {
  const answer = { saved: [] as object[], deleted: [] as object[], conflicts: [] as object[], refused: [] as object[] };
  entries.forEach((entry, index) => {
    const create = entry.rkey === "";
    const rkey = create ? entry.key || `3jzfcijpj2z${version + 22}` : entry.rkey;
    if (pageGone || (create ? store.has(rkey) : store.get(rkey)?.cid !== entry.cid)) {
      answer.conflicts.push({ rkey: entry.rkey, index });
    } else if (
      (entry.op === "edit" || entry.op === "content") &&
      narrows(cardVisibility(level, store.get(rkey)?.visibility), (entry.audience || "only-me") as Visibility)
    ) {
      answer.refused.push({ rkey: entry.rkey, index, code: "audience_widened" });
    } else if (entry.op === "delete") {
      store.delete(rkey);
      answer.deleted.push({ rkey, index });
    } else {
      const cid = entry.op === "place" ? entry.cid : `cid-${version++}`;
      const body = entry.op === "place" ? (store.get(rkey) as Card) : entry.body;
      const { layout, visibility } = store.get(rkey) ?? {};
      store.set(rkey, { ...body, rkey, cid, layout: entry.layout ?? layout, visibility });
      answer.saved.push({ rkey, cid, index });
    }
  });
  return answer;
}

beforeEach(() => {
  store = new Map();
  level = "public";
  sent = [];
  noPage = true;
  pageGone = false;
  firstPages = [];
  left = {};
  version = 1;
  fates = [];
  readable = true;
  writing = Promise.resolve();
  server.submit = async (form) => {
    const fate = fates.shift() ?? "answer";
    const entries = entriesOf(form);
    sent.push(entries);
    firstPages.push(form.get("firstPage") === "1");
    const before = writing;
    const letGo = fate === "hold" || fate === "late" ? new Promise<void>((give) => (release = give)) : undefined;
    const writes = (async () => {
      await before;
      await letGo;
      return write(fate === "drop" ? [] : fate === "part" ? entries.slice(0, 1) : entries);
    })();
    writing = writes;
    if (fate === "late") return { result: { type: "error" }, update: () => Promise.resolve() };
    const written = await writes;
    noPage = false;
    if (fate !== "answer" && fate !== "unconfirmed")
      return { result: { type: "error" }, update: () => Promise.resolve() };
    const conflicts = entries.map(({ rkey }, index) => ({ rkey, index }));
    const save = fate === "answer" ? written : { saved: [], deleted: [], conflicts, refused: [] };
    const answer = { error: null, save: { unsaved: [], ...save, ...left } };
    return {
      result: { type: "success" },
      update: () =>
        view.rerender({ data: readable ? dataNow() : { ...dataNow(), cards: null }, form: answer } as never),
    };
  };
  view = render(Page, { props: { data: dataNow(), form: null } as never });
});

const cards = () =>
  [...store.values()].map((card) => (card.kind === "text" ? card.text.trim() : card.items.join(", "))).sort();
const addSkills = async (skill: string) => {
  await fireEvent.keyDown(document.body, { key: "n" });
  await fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Skills/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await addSkill(skill);
};
const addSkill = async (skill: string) => {
  const add = screen.getAllByRole("button", { name: "Add skill" }).at(-1) as HTMLElement;
  await fireEvent.click(add);
  const form = await screen.findByRole("dialog");
  await fireEvent.input(within(form).getByLabelText("Skill"), { target: { value: skill } });
  await fireEvent.click(within(form).getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};
/** Puts `text` in the page's one text card, as typing would, and leaves it. */
const typeWords = async (text: string) => {
  // The first import of the editor's chunks is slow on a busy machine.
  const words = await waitFor(
    () => {
      const found = view.container.querySelector<HTMLElement>(".ProseMirror p");
      if (found === null) throw new Error("no editor yet");
      return found;
    },
    { timeout: 30_000 },
  );
  words.textContent = text;
  await new Promise((done) => setTimeout(done, 0));
  await fireEvent.blur(words.closest(".ProseMirror") as HTMLElement);
};
const removeCard = async (at = -1) => {
  const before = screen.getAllByRole("article");
  const card = before.at(at) as HTMLElement;
  card.focus();
  await fireEvent.keyDown(card, { key: "Delete" });
  await waitFor(() => expect(screen.queryAllByRole("article")).toHaveLength(before.length - 1));
};
const pressSave = async () => {
  const before = sent.length;
  const button = await screen.findByRole("button", { name: /^(Save|Retry)/ });
  await waitFor(() => expect(button).toBeEnabled());
  await fireEvent.click(button);
  await waitFor(() => expect(sent.length).toBeGreaterThan(before));
};
const lost = () => screen.findByText(/That didn't go through/);

test("a new card saved again after its answer was lost, with an edit in between, is one card with that edit", async () => {
  await addSkills("Clay");
  fates = ["lose"];
  await pressSave();
  await lost();
  await addSkill("Glaze");
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Glaze"]);
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(pendingSave()).toBeNull();
});

test.each([
  ["the save ends", "hold"],
  ["the answer is lost, the write still running", "late"],
] as const)("a new card removed before %s stays removed", async (_when, fate) => {
  await addSkills("Clay");
  fates = [fate];
  await pressSave();
  await removeCard();
  expect(cards()).toEqual([]);
  if (fate === "hold") release();
  await lost();
  // The card may be on the page: leaving or signing out still asks.
  expect(pendingSave()).not.toBeNull();
  await pressSave();
  release();
  await waitFor(() => expect(cards()).toEqual([]));
  await waitFor(() => expect(pendingSave()).toBeNull());
  expect(screen.queryByRole("button", { name: /Clay/ })).toBeNull();
});

test("a new text card emptied after its answer was lost leaves the page, as one removed does", async () => {
  await typeWords("Half a thought");
  fates = ["lose"];
  await pressSave();
  await lost();
  expect(cards()).toEqual(["Half a thought"]);
  await typeWords("");
  // Its words may be on the page: leaving or signing out still asks.
  expect(pendingSave()).not.toBeNull();
  await pressSave();
  await waitFor(() => expect(cards()).toEqual([]));
  await waitFor(() => expect(pendingSave()).toBeNull());
}, 60_000);

test("saved again unchanged, it is one card, and there is nothing left to save", async () => {
  await addSkills("Clay");
  fates = ["lose"];
  await pressSave();
  await lost();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay"]);
  expect(pendingSave()).toBeNull();
});

test("however many saves are lost, it is one card with the last words", async () => {
  await addSkills("Clay");
  fates = ["lose", "lose", "lose"];
  await pressSave();
  await lost();
  await addSkill("Glaze");
  await pressSave();
  await lost();
  await addSkill("Kiln");
  await pressSave();
  await lost();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Glaze, Kiln"]);
});

test("several new cards, one of them written, one of them edited since, are each one card", async () => {
  for (const fate of ["lose", "part"] as const) {
    await addSkills(`${fate} one`);
    await addSkills(`${fate} two`);
    fates = [fate];
    await pressSave();
    await lost();
    await addSkill(`${fate} more`);
    await pressSave();
    await screen.findByText("Saved");
    expect(cards()).toEqual([`${fate} one`, `${fate} two, ${fate} more`]);
    view.unmount();
    store.clear();
    view = render(Page, { props: { data: dataNow(), form: null } as never });
  }
});

test("one of two new cards alike removed after a lost answer takes only itself off the page", async () => {
  await addSkills("Clay");
  await addSkills("Clay");
  fates = ["lose"];
  await pressSave();
  await lost();
  const [first] = [...store.keys()];
  await removeCard(-1);
  await pressSave();
  await waitFor(() => expect([...store.keys()]).toEqual([first]));
  expect(screen.getAllByRole("article")).toHaveLength(1);
});

test("two saves lost in a row, and the later one's new card removed: only the first card is left", async () => {
  fates = ["lose", "lose"];
  await addSkills("Clay");
  await pressSave();
  await lost();
  await addSkills("Glaze");
  await pressSave();
  await waitFor(() => expect(cards()).toEqual(["Clay", "Glaze"]));
  await removeCard(-1);
  await pressSave();
  await waitFor(() => expect(cards()).toEqual(["Clay"]));
  await screen.findByText("Saved");
  expect(screen.getAllByRole("article")).toHaveLength(1);
});

test("a save the store may have taken says nothing went wrong once the page shows it did", async () => {
  await addSkills("Clay");
  fates = ["unconfirmed"];
  await pressSave();
  await screen.findByText("Saved");
  expect(screen.queryByText(/couldn't be saved/)).toBeNull();
  expect(cards()).toEqual(["Clay"]);
});

test("changed in another window since, it is a conflict: neither version is lost or written over", async () => {
  await addSkills("Clay");
  fates = ["lose"];
  await pressSave();
  await lost();
  const [key] = [...store.keys()] as [string];
  store.set(key, { ...(store.get(key) as Card), kind: "skills", cid: "cid-theirs", items: ["Clay", "Theirs"] });
  await addSkill("Mine");
  await pressSave();
  expect(await screen.findAllByText(/changed somewhere else since you opened it/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay, Theirs"]);
  expect(screen.getByRole("button", { name: /Mine/ })).toBeInTheDocument();
  await pressSave();
  expect(await screen.findAllByText(/changed somewhere else since you opened it/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay, Theirs"]);
  expect(screen.getByRole("button", { name: /Mine/ })).toBeInTheDocument();
});

test("removed here and changed in another window since, it is left on the page", async () => {
  await addSkills("Clay");
  fates = ["hold"];
  await pressSave();
  await removeCard();
  release();
  await lost();
  const [key] = [...store.keys()] as [string];
  store.set(key, { ...(store.get(key) as Card), kind: "skills", cid: "cid-theirs", items: ["Clay", "Theirs"] });
  await pressSave();
  expect(await screen.findByRole("button", { name: /Theirs/ })).toBeInTheDocument();
  expect(cards()).toEqual(["Clay, Theirs"]);
  expect(pendingSave()).toBeNull();
});

test("what the member changes while the lost save is being settled waits for their own press of Save", async () => {
  await addSkills("Clay");
  fates = ["lose", "answer"];
  await pressSave();
  await lost();
  await addSkill("Glaze");
  const answer = server.submit;
  let letGo = (): void => undefined;
  server.submit = async (form) => {
    const given = await answer(form);
    await new Promise<void>((give) => (letGo = give));
    return given;
  };
  await pressSave();
  await addSkill("Half a wo");
  server.submit = answer;
  letGo();
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled());
  // Time for a save nobody asked for to go out and be written.
  await new Promise((done) => setTimeout(done, 50));
  expect(cards()).toEqual(["Clay"]);
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Glaze, Half a wo"]);
});

test("Sign out's save is over once the card and its edit are both saved", async () => {
  await addSkills("Clay");
  fates = ["lose"];
  await pressSave();
  await lost();
  await addSkill("Glaze");
  expect(await pendingSave()?.()).toBe(true);
  expect(cards()).toEqual(["Clay, Glaze"]);
});

/** Opens the page anew, as stored: `cards`, on a page at `page`. */
const open = (page: Visibility, ...cards: Card[]) => {
  view.unmount();
  level = page;
  for (const card of cards) store.set(card.rkey, card);
  view = render(Page, { props: { data: dataNow(), form: null } as never });
};
const CARD = "3jzfcijpj2z2a";
const skills = (visibility?: Visibility): Card & { kind: "skills" } => ({
  kind: "skills",
  items: ["Clay"],
  rkey: CARD,
  cid: "cid-clay",
  layout: { x: 0, y: 0, w: 1, h: 2 },
  visibility,
});

test("words written for few are not saved for more by a retry: the member is told, and presses Save again", async () => {
  open("only-me");
  await addSkills("Clay");
  fates = ["drop"];
  await pressSave();
  await lost();
  level = "public";
  await pressSave();
  expect(await screen.findAllByText(/Your page is public now.*anyone could read it/)).not.toHaveLength(0);
  // Time for a save nobody asked for to go out and be written.
  await new Promise((done) => setTimeout(done, 50));
  expect(cards()).toEqual([]);
  expect(screen.getByRole("button", { name: /Clay/ })).toBeInTheDocument();
  expect(pendingSave()).not.toBeNull();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay"]);
});

test("an edit in a window opened before the page was opened up waits for the member too, as Sign out's save does", async () => {
  open("friends", skills());
  await addSkill("Secret");
  level = "followers";
  expect(await pendingSave()?.()).toBe(false);
  expect(await screen.findAllByText(/Your page is open to your followers now/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay"]);
  expect(screen.getByRole("button", { name: /Secret/ })).toBeInTheDocument();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Secret"]);
});

test("a card opened up on its own, elsewhere, waits for the member too", async () => {
  open("public", skills("only-me"));
  await addSkill("Secret");
  store.set(CARD, skills());
  await pressSave();
  expect(await screen.findAllByText(/This card would be public now/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay"]);
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Secret"]);
});

test("a page opened up elsewhere is told of at Save, though the editor read the page again since the words", async () => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  await view.rerender({ data: dataNow(), form: null } as never);
  await pressSave();
  expect(await screen.findAllByText(/Your page is public now/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay"]);
});

test("words written after the editor read the new level are saved at once", async () => {
  open("only-me", skills());
  level = "public";
  await view.rerender({ data: dataNow(), form: null } as never);
  await addSkill("Glaze");
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Glaze"]);
});

test("a page made for fewer people meanwhile refuses nothing", async () => {
  open("public", skills());
  await addSkill("Glaze");
  level = "only-me";
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Glaze"]);
});

test("a card for the member alone, deleted and put back while the save ran, is not made again for everyone", async () => {
  open("public", skills("only-me"), { ...skills(), rkey: "3jzfcijpj2z2b", cid: "cid-other", items: ["Other"] });
  await removeCard(0);
  fates = ["answer"];
  const answer = server.submit;
  let letGo = (): void => undefined;
  server.submit = async (form) => {
    await new Promise<void>((give) => (letGo = give));
    return answer(form);
  };
  await fireEvent.click(await screen.findByRole("button", { name: /^Save/ }));
  await fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  await screen.findByRole("button", { name: /Clay/ });
  server.submit = answer;
  letGo();
  await waitFor(() => expect(cards()).toEqual(["Other"]));
  await pressSave();
  expect(await screen.findAllByText(/This card would be public now/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Other"]);
});

test("on a page whose level could not be read, nothing is saved for others before the member was told who they are", async () => {
  open("public", skills());
  view.unmount();
  view = render(Page, { props: { data: { ...dataNow(), pageLevel: null }, form: null } as never });
  await addSkill("Glaze");
  await pressSave();
  expect(await screen.findAllByText(/This card would be public now/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay"]);
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Glaze"]);
});

// The save flow's table in docs/site/profile-editor.md, "Who a save is for" and "A save with no answer".
const warning = /public now.*anyone could read it/;
/** The warnings in the save bar, one for each card. */
const warnings = () => screen.queryAllByText(warning, { selector: "#save-bar li" });
const warned = (count = 1) => waitFor(() => expect(warnings()).toHaveLength(count));
/** Time for a save nobody asked for to go out and be written. */
const settle = () => new Promise((done) => setTimeout(done, 50));
/** Another window changes who sees the page, and this one reads it again. */
const pageBecomes = async (page: Visibility) => {
  level = page;
  await view.rerender({ data: dataNow(), form: null } as never);
};
/** Presses Save, runs `during` while the save is out, and lets its answer come. */
const saveWhile = async (during: () => Promise<void>) => {
  const answer = server.submit;
  let letGo = (): void => undefined;
  server.submit = async (form) => {
    await new Promise<void>((give) => (letGo = give));
    return answer(form);
  };
  await fireEvent.click(await screen.findByRole("button", { name: /^Save/ }));
  await during();
  server.submit = answer;
  letGo();
};

test("refused as wider: typing on, during the save or after it, neither hides the warning nor publishes", async () => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  await saveWhile(() => addSkill("More"));
  await warned();
  await addSkill("Yet more");
  expect(warnings()).toHaveLength(1);
  expect(cards()).toEqual(["Clay"]);
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Secret, More, Yet more"]);
});

test("unsaved: public, then private, then public again: the words written in private are not saved for everyone", async () => {
  open("public", skills());
  await addSkill("Open");
  await pageBecomes("only-me");
  await addSkill("Secret");
  await pageBecomes("public");
  await pressSave();
  await warned();
  expect(cards()).toEqual(["Clay"]);
});

test("refused as wider: one card's warning says nothing for a card added meanwhile", async () => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  await saveWhile(() => addSkills("Diary"));
  await warned();
  await pressSave();
  // The first card was accepted; the second gets its own warning.
  await waitFor(() => expect(cards()).toEqual(["Clay, Secret"]));
  await warned();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Secret", "Diary"]);
});

test("refused as wider: the warning goes once the page is read and nobody more would read the card", async () => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  await pressSave();
  await warned();
  await pageBecomes("only-me");
  await warned(0);
  level = "public";
  await pressSave();
  await warned();
  expect(cards()).toEqual(["Clay"]);
});

test("refused as wider, and the page cannot be read: each press asks once and publishes nothing", async () => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  readable = false;
  for (const presses of [1, 2]) {
    await pressSave();
    expect(await screen.findAllByText(/More people could read this card now/)).not.toHaveLength(0);
    await settle();
    expect(sent).toHaveLength(presses);
  }
  expect(cards()).toEqual(["Clay"]);
  readable = true;
  await pressSave();
  await warned();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay, Secret"]);
});

test("Sign out's save is not a press of Save: with the warning on the screen it publishes nothing", async () => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  await pressSave();
  await warned();
  expect(await pendingSave()?.()).toBe(false);
  expect(cards()).toEqual(["Clay"]);
});

test.each([
  ["Save incomplete", { stopped: "pds_unreachable" }],
  ["Not saved", { undeleted: [{ rkey: "gone", index: 1, again: false }] }],
])("a warning behind another alert (%s) is not accepted by the next press", async (title, alert) => {
  open("only-me", skills());
  await addSkill("Secret");
  level = "public";
  const answer = server.submit;
  server.submit = async (form) => {
    const { result } = (await answer(form)) as { result: object };
    const save = { saved: [], deleted: [], conflicts: [], unsaved: [], ...alert };
    const refused = [{ rkey: CARD, index: 0, code: "audience_widened" }];
    const form_ = { error: null, save: { ...save, refused } };
    return { result, update: () => view.rerender({ data: dataNow(), form: form_ } as never) };
  };
  await pressSave();
  await screen.findByText(title);
  expect(warnings()).toEqual([]);
  server.submit = answer;
  await pressSave();
  await warned();
  expect(cards()).toEqual(["Clay"]);
});

test("after an incomplete save, a refusal for another account says so in place of Retry, until a save goes through", async () => {
  await addSkills("Clay");
  const answer = server.submit;
  const answers = (type: string, form: object) => {
    server.submit = async (sending) => {
      sent.push(entriesOf(sending));
      return { result: { type }, update: () => view.rerender({ data: dataNow(), form } as never) };
    };
  };
  const nothing = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [] };
  answers("success", { error: null, save: { ...nothing, stopped: "pds_unreachable" } });
  await pressSave();
  await screen.findByText("Save incomplete");

  // As the request gate answers a form post (refusal-page.ts `refusalAction`).
  answers("failure", { error: messageOf("account.changed") });
  await pressSave();
  expect(await screen.findByText(messageOf("account.changed"), { ignore: ".sr-only" })).toBeInTheDocument();
  expect(screen.getByText("Not saved")).toBeInTheDocument();
  expect(screen.queryByText(/Save incomplete|Retry/)).toBeNull();

  // Its own member is signed in again: the same words go.
  server.submit = answer;
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay"]);
});

test.each([
  ["signed_out", "Sign in", "/login"],
  ["session_ended", "Reconnect", "/login/reconnect"],
])("a save stopped by %s keeps the words and links to %s", async (stopped, name, href) => {
  open("public", skills());
  await addSkill("Weaving");
  const save = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [], stopped };
  server.submit = async (form) => {
    sent.push(entriesOf(form));
    return {
      result: { type: "failure", status: 401 },
      update: () => view.rerender({ data: dataNow(), form: { error: "", save } } as never),
    };
  };
  await pressSave();
  const alert = (await screen.findByText("Not saved")).closest<HTMLElement>("#save-notice");
  if (alert === null) throw new Error("no notice");
  expect(within(alert).getByRole("link", { name })).toHaveAttribute(
    "href",
    expect.stringMatching(new RegExp(`${href}$`)),
  );
  expect(alert).toHaveTextContent("Your words are still here");
  expect(cards()).toEqual(["Clay"]);
});

test("unanswered, and the page cannot be read: nothing is sent again without a press, and Save stays on offer", async () => {
  await typeWords("Half a thought");
  fates = ["lose"];
  await pressSave();
  await lost();
  await typeWords("");
  readable = false;
  for (const presses of [2, 3]) {
    await pressSave();
    await settle();
    expect(sent).toHaveLength(presses);
    expect(await screen.findByRole("button", { name: /^Save/ })).toBeEnabled();
  }
  expect(pendingSave()).not.toBeNull();
  // Read again, the page shows the card the lost save made, and it goes, as it was emptied.
  readable = true;
  await pressSave();
  await waitFor(() => expect(cards()).toEqual([]));
  await waitFor(() => expect(pendingSave()).toBeNull());
  expect(sent).toHaveLength(5);
}, 60_000);

test("unanswered: a page read from before that save settles nothing", async () => {
  await addSkills("Clay");
  fates = ["hold"];
  await pressSave();
  // Read while the save is out, before it is written.
  await view.rerender({ data: dataNow(), form: null } as never);
  release();
  await lost();
  await removeCard();
  readable = false;
  await pressSave();
  await settle();
  expect(sent).toHaveLength(2);
  expect(pendingSave()).not.toBeNull();
  readable = true;
  await pressSave();
  await waitFor(() => expect(cards()).toEqual([]));
});

test("only the save of an editor that found no page says that it makes the first one", async () => {
  await addSkills("Clay");
  await pressSave();
  await screen.findByText("Saved");
  await addSkills("Glaze");
  await pressSave();
  await waitFor(() => expect(cards()).toEqual(["Clay", "Glaze"]));
  expect(firstPages).toEqual([true, false]);
});

test("while the page is missing the card says where to choose who sees it, and is saved from here once that is done", async () => {
  await addSkills("Clay");
  pageGone = true;
  await pressSave();
  await screen.findAllByText(
    /^Your page isn't there: open Settings › Privacy in another tab, choose who can see your page/,
  );
  expect(screen.queryByText(/changed somewhere else/)).toBeNull();
  pageGone = false;
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay"]);
});

test.each([
  ["cannot make private", { picturesStay: "listed" }, "Some pictures stay public"],
  ["still has to make private", { picturesPublic: true }, "Some pictures are still public"],
] as const)(
  "a deleted card's picture that unset %s is told of though the page cannot be read again, until it can",
  async (_what, said, title) => {
    await addSkills("Clay");
    await pressSave();
    await screen.findByText("Saved");
    [left, readable] = [said, false];
    await removeCard();
    await pressSave();
    expect(cards()).toEqual([]);
    expect(await screen.findByText(title)).toBeVisible();
    // Read again and failing still, the page says no more than before.
    await view.rerender({ data: { ...dataNow(), cards: null } } as never);
    expect(screen.getByText(title)).toBeVisible();
    [left, readable] = [{}, true];
    await view.rerender({ data: dataNow() } as never);
    expect(screen.queryByText(title)).toBeNull();
  },
);
