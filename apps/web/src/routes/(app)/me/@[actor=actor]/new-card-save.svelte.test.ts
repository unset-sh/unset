// A new card whose save was written but never answered: it is one card however often it is sent, and one removed in the
// meantime does not come back. The page is real; SvelteKit's form submission is stood in for, with a store that keeps
// what each save sent the way PATCH /me/page/documents does.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import { pendingSave } from "#lib/shell/unsaved.ts";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" }, route: {} },
}));

type Layout = { x: number; y: number; w: number; h: number };
type Card = { kind: "skills"; rkey: string; cid: string; items: string[]; layout?: Layout | undefined };
type Entry = { op: string; rkey: string; cid: string; key: string; items: string[]; layout?: Layout | undefined };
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
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
});

/** The cards as stored, by record key. */
let store: Map<string, Card>;
let sent: Entry[][];
let version: number;
/**
 * What becomes of the next saves, in order: answered (the default); written with the answer lost, at once or once the
 * test lets go; the first card written and the answer lost; or written, with an answer that only says it may have been.
 */
let fates: ("answer" | "lose" | "hold" | "part" | "unconfirmed")[];
let release: () => void;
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
    items: (JSON.parse(column("content")[at] || "null") as { items?: string[] } | null)?.items ?? [],
    layout: layoutOf(column("layout")[at] ?? ""),
  }));
};

/** Writes a save as the API does: a create at its key, or at a new one when it names none; never over another card. */
function write(entries: readonly Entry[]) {
  const answer = { saved: [] as object[], deleted: [] as object[], conflicts: [] as object[] };
  entries.forEach((entry, index) => {
    const create = entry.rkey === "";
    const rkey = create ? entry.key || `3jzfcijpj2z${version + 22}` : entry.rkey;
    if (create ? store.has(rkey) : store.get(rkey)?.cid !== entry.cid) {
      answer.conflicts.push({ rkey: entry.rkey, index });
    } else if (entry.op === "delete") {
      store.delete(rkey);
      answer.deleted.push({ rkey, index });
    } else {
      const cid = entry.op === "place" ? entry.cid : `cid-${version++}`;
      const items = entry.op === "place" ? (store.get(rkey)?.items ?? []) : entry.items;
      store.set(rkey, { kind: "skills", rkey, cid, items, layout: entry.layout ?? store.get(rkey)?.layout });
      answer.saved.push({ rkey, cid, index });
    }
  });
  return answer;
}

beforeEach(() => {
  store = new Map();
  sent = [];
  version = 1;
  fates = [];
  server.submit = async (form) => {
    const fate = fates.shift() ?? "answer";
    const entries = entriesOf(form);
    sent.push(entries);
    const written = write(fate === "part" ? entries.slice(0, 1) : entries);
    if (fate === "hold") await new Promise<void>((give) => (release = give));
    if (fate !== "answer" && fate !== "unconfirmed")
      return { result: { type: "error" }, update: () => Promise.resolve() };
    const conflicts = entries.map(({ rkey }, index) => ({ rkey, index }));
    const save = fate === "answer" ? written : { saved: [], deleted: [], conflicts };
    const answer = { error: null, save: { refused: [], unsaved: [], ...save } };
    return { result: { type: "success" }, update: () => view.rerender({ data: dataNow(), form: answer } as never) };
  };
  view = render(Page, { props: { data: dataNow(), form: null } as never });
});

const cards = () => [...store.values()].map(({ items }) => items.join(", ")).sort();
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

test("a new card removed while its save was out stays removed when the answer is lost", async () => {
  await addSkills("Clay");
  fates = ["hold"];
  await pressSave();
  await removeCard();
  release();
  await lost();
  // The card may be on the page: leaving or signing out still asks.
  expect(pendingSave()).not.toBeNull();
  await pressSave();
  await waitFor(() => expect(cards()).toEqual([]));
  await waitFor(() => expect(pendingSave()).toBeNull());
  expect(screen.queryByRole("button", { name: /Clay/ })).toBeNull();
});

test("saved again unchanged, it is one card, and there is nothing left to save", async () => {
  await addSkills("Clay");
  fates = ["lose"];
  await pressSave();
  await lost();
  await pressSave();
  await screen.findByText("Saved");
  expect(cards()).toEqual(["Clay"]);
  expect(sent).toHaveLength(2);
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
  await waitFor(() => expect(sent).toHaveLength(3));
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
  store.set(key, { ...(store.get(key) as Card), cid: "cid-theirs", items: ["Clay", "Theirs"] });
  await addSkill("Mine");
  await pressSave();
  expect(await screen.findAllByText(/changed somewhere else since you opened it/)).not.toHaveLength(0);
  expect(cards()).toEqual(["Clay, Theirs"]);
  expect(screen.getByRole("button", { name: /Mine/ })).toBeInTheDocument();
  await pressSave();
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(cards()).toEqual(["Clay, Theirs"]);
});

test("removed here and changed in another window since, it is left on the page", async () => {
  await addSkills("Clay");
  fates = ["hold"];
  await pressSave();
  await removeCard();
  release();
  await lost();
  const [key] = [...store.keys()] as [string];
  store.set(key, { ...(store.get(key) as Card), cid: "cid-theirs", items: ["Clay", "Theirs"] });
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
  expect(sent).toHaveLength(2);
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
