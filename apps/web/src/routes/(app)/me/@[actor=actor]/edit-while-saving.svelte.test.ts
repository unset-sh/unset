// What a member changes while a save is out stays theirs: it shows, it counts as unsaved, and the next save sends it,
// whether the save went through, failed or met a card changed elsewhere. The page is real; SvelteKit's form submission
// is stood in for, so a test holds the answer and then gives it.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import { pendingSave } from "#lib/shell/unsaved.ts";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: {
    url: new URL("https://unset.test/me/@ada.unset.test"),
    params: { actor: "ada.unset.test" },
    route: {},
    data: {},
  },
}));

type Answer = { result: { type: "success" | "failure" | "error" }; update: () => Promise<void> };
const server = vi.hoisted(() => ({
  sent: [] as FormData[],
  /** Gives the answer of the save that is out. */
  answer: (_: unknown): void => undefined,
}));
vi.mock("$app/forms", () => ({
  enhance: (form: HTMLFormElement, submit: import("$app/forms").SubmitFunction) => {
    const send = async (event: SubmitEvent) => {
      event.preventDefault();
      const formData = new FormData(form);
      const held = new Promise<unknown>((give) => (server.answer = give));
      const done = await submit({ formData, cancel: () => undefined } as never);
      server.sent.push(formData);
      await done?.((await held) as never);
    };
    const listener = (event: SubmitEvent) => void send(event);
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
}));

type Props = Parameters<typeof Page>[1];
type Card = Record<string, unknown> & { rkey: string; cid: string };
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const dataWith = (cards: readonly Card[] | null) => ({
  profile: { did: DID, handle: "ada.unset.test" },
  name: "Ada",
  cards,
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
});
const ALBUM = "3jzfcijpj2z2a";
const TOOLS = "3jzfcijpj2z2b";
const pictures = (cid: string, ...names: string[]): Card => ({
  kind: "pictures",
  rkey: ALBUM,
  cid,
  images: names.map((alt) => ({ image: { uri: `at://${DID}/sh.unset.embed.image/${alt}`, cid: `img-${alt}` }, alt })),
  layout: { x: 0, y: 0, w: 2, h: 2 },
});
const skills = (cid: string, ...items: string[]): Card => ({
  kind: "skills",
  rkey: TOOLS,
  cid,
  items,
  layout: { x: 2, y: 0, w: 2, h: 1 },
});

let view: ReturnType<typeof render>;
/** The page's data as it opened, which an answer without a reload leaves as it is. */
let shown: ReturnType<typeof dataWith>;
const opened = (...cards: Card[]) => {
  shown = dataWith(cards);
  view = render(Page, { props: { data: shown, form: null } as unknown as Props });
};
const save = (parts: object) => ({
  error: null,
  save: { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [], ...parts },
});
/** The save's answer: the page reloads with `cards` (null for a reload that failed). */
const answers = (cards: readonly Card[] | null, parts: object) =>
  server.answer({
    result: { type: "success" },
    update: () => view.rerender({ data: dataWith(cards), form: save(parts) }),
  } satisfies Answer);
const pressSave = async () => {
  const before = server.sent.length;
  await waitFor(() => expect(screen.getByRole("button", { name: /^(Save|Retry)/ })).toBeEnabled());
  await fireEvent.click(screen.getByRole("button", { name: /^(Save|Retry)/ }));
  await waitFor(() => expect(server.sent).toHaveLength(before + 1));
};
const undo = () => fireEvent.click(screen.getByRole("button", { name: "Undo" }));
const remove = async (tile: RegExp, item: string) => {
  await fireEvent.click(await screen.findByRole("button", { name: tile }));
  const form = await screen.findByRole("dialog");
  await fireEvent.click(within(form).getByRole("button", { name: `Remove ${item}` }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};
/** What the next save sends: each card's content, by the record and version it changes. */
const lastSent = () => {
  const form = server.sent.at(-1) as FormData;
  return form.getAll("rkey").map((rkey, at) => ({
    op: form.getAll("op")[at],
    rkey,
    cid: form.getAll("cid")[at],
    content: JSON.parse((form.getAll("content")[at] as string) || "null") as {
      images?: { alt: string }[];
      items?: string[];
    } | null,
  }));
};
const names = (images: { alt: string }[] | undefined) => images?.map(({ alt }) => alt);
/** The answer is in, and the page says there is something to save. */
const unsaved = async () => {
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled());
  expect(screen.getByText("Your page has changes to save.")).toBeInTheDocument();
};

beforeEach(() => {
  server.sent = [];
});

test("a picture brought back while its removal was being saved stays, unsaved, and the next save puts it back", async () => {
  opened(pictures("cid-1", "mug", "bowl"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  await undo();
  await screen.findByRole("button", { name: "Edit picture 1 of 2: mug" });
  // Nothing of it is saved yet, so leaving or signing out still asks.
  expect(pendingSave()).not.toBeNull();
  answers([pictures("cid-2", "bowl")], { saved: [{ rkey: ALBUM, cid: "cid-2", index: 0 }] });
  await unsaved();
  expect(screen.getByRole("button", { name: "Edit picture 1 of 2: mug" })).toBeInTheDocument();
  await pressSave();
  const [entry] = lastSent();
  expect(entry).toMatchObject({ rkey: ALBUM, cid: "cid-2" });
  expect(names(entry?.content?.images)).toEqual(["mug", "bowl"]);
});

test("it stays when the page could not be read again after the save", async () => {
  opened(pictures("cid-1", "mug", "bowl"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  await undo();
  answers(null, { saved: [{ rkey: ALBUM, cid: "cid-2", index: 0 }] });
  await unsaved();
  await pressSave();
  const [entry] = lastSent();
  expect(entry).toMatchObject({ rkey: ALBUM, cid: "cid-2" });
  expect(names(entry?.content?.images)).toEqual(["mug", "bowl"]);
});

test("it stays when the save got no answer, and comes to light as unsaved once the page shows that save landed", async () => {
  opened(pictures("cid-1", "mug", "bowl"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  await undo();
  server.answer({ result: { type: "error" }, update: () => Promise.resolve() } satisfies Answer);
  await screen.findByText(/That didn't go through/);
  expect(screen.getByRole("button", { name: "Edit picture 1 of 2: mug" })).toBeInTheDocument();
  // The save may have landed all the same, so the picture is not known to be on the page: it can be saved.
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled());
  expect(pendingSave()).not.toBeNull();
  await view.rerender({ data: dataWith([pictures("cid-2", "bowl")]) });
  expect(await screen.findByRole("button", { name: "Edit picture 1 of 2: mug" })).toBeInTheDocument();
  await pressSave();
  expect(names(lastSent()[0]?.content?.images)).toEqual(["mug", "bowl"]);
});

test("saved again after no answer, it is on the page whether or not the first save landed", async () => {
  for (const landed of [true, false]) {
    opened(pictures("cid-1", "mug", "bowl"));
    await remove(/^Edit picture 1 of 2: mug$/, "picture");
    await pressSave();
    await undo();
    server.answer({ result: { type: "error" }, update: () => Promise.resolve() } satisfies Answer);
    await screen.findByText(/That didn't go through/);
    await pressSave();
    expect(lastSent()[0]).toMatchObject({ rkey: ALBUM, cid: "cid-1" });
    expect(names(lastSent()[0]?.content?.images)).toEqual(["mug", "bowl"]);
    if (landed) {
      // The version moved with the first save, so the second is a conflict with the member's own change.
      answers([pictures("cid-2", "bowl")], { conflicts: [{ rkey: ALBUM, index: 0 }] });
      await pressSave();
      expect(lastSent()[0]).toMatchObject({ rkey: ALBUM, cid: "cid-2" });
      expect(names(lastSent()[0]?.content?.images)).toEqual(["mug", "bowl"]);
    } else {
      answers([pictures("cid-3", "mug", "bowl")], { saved: [{ rkey: ALBUM, cid: "cid-3", index: 0 }] });
      await screen.findByText("Saved");
    }
    view.unmount();
  }
});

test("after a conflict it stays, unsaved, and never overwrites the version from elsewhere", async () => {
  opened(pictures("cid-1", "mug", "bowl"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  await undo();
  answers([pictures("cid-9", "stall")], { conflicts: [{ rkey: ALBUM, index: 0 }] });
  await unsaved();
  expect(screen.getByRole("button", { name: "Edit picture 1 of 2: mug" })).toBeInTheDocument();
  await pressSave();
  expect(lastSent()[0]).toMatchObject({ rkey: ALBUM, cid: "cid-1" });
});

test("Undo still works after the answer when it belongs to a change made during the save, and undoes only that", async () => {
  opened(pictures("cid-1", "mug", "bowl"), skills("cid-s", "Clay", "Glaze"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  await remove(/Clay/, "skill");
  answers([pictures("cid-2", "bowl"), skills("cid-s", "Clay", "Glaze")], {
    saved: [{ rkey: ALBUM, cid: "cid-2", index: 0 }],
  });
  await screen.findByText("Skill removed");
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled());
  await undo();
  await screen.findByRole("button", { name: /Clay/ });
  expect(screen.getByRole("button", { name: "Edit picture 1 of 1: bowl" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull());
});

test("the Undo of a change that was saved goes with it", async () => {
  opened(pictures("cid-1", "mug", "bowl"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  answers([pictures("cid-2", "bowl")], { saved: [{ rkey: ALBUM, cid: "cid-2", index: 0 }] });
  await screen.findByText("Saved");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("a card made shorter and put back while it was being saved is unsaved at its first size", async () => {
  opened(pictures("cid-1", "mug", "bowl"));
  const card = () => screen.getByRole("article");
  card().focus();
  await fireEvent.keyDown(card(), { key: "ArrowUp", shiftKey: true });
  await waitFor(() => expect(card()).toHaveAccessibleName(/2 wide, 1 tall/));
  await pressSave();
  await undo();
  await waitFor(() => expect(card()).toHaveAccessibleName(/2 wide, 2 tall/));
  answers([{ ...pictures("cid-1", "mug", "bowl"), layout: { x: 0, y: 0, w: 2, h: 1 } }], {
    saved: [{ rkey: ALBUM, cid: "cid-1", index: 0 }],
  });
  await unsaved();
  expect(card()).toHaveAccessibleName(/2 wide, 2 tall/);
});

test("a card brought back while its delete got no answer is made again when that delete landed", async () => {
  opened(pictures("cid-1", "mug"), skills("cid-s", "Clay"));
  screen.getAllByRole("article")[1]?.focus();
  await fireEvent.keyDown(screen.getAllByRole("article")[1] as HTMLElement, { key: "Delete" });
  await screen.findByText("Skills card deleted");
  await pressSave();
  await undo();
  await screen.findByRole("button", { name: /Clay/ });
  // The API's own failure says nothing of what the store took.
  server.answer({
    result: { type: "failure", status: 503 } as never,
    update: () =>
      view.rerender({
        data: shown,
        form: { error: "Your page can't be reached.", save: null },
      }),
  } satisfies Answer);
  await screen.findByText("Your page can't be reached.");
  await view.rerender({ data: dataWith([pictures("cid-1", "mug")]), form: null });
  expect(await screen.findByRole("button", { name: /Clay/ })).toBeInTheDocument();
  await pressSave();
  expect(lastSent().find(({ content }) => content?.items?.[0] === "Clay")).toMatchObject({ op: "content", rkey: "" });
});

test("Undo of a later change still works after a save that failed", async () => {
  opened(pictures("cid-1", "mug", "bowl"), skills("cid-s", "Clay", "Glaze"));
  await remove(/^Edit picture 1 of 2: mug$/, "picture");
  await pressSave();
  await remove(/Clay/, "skill");
  server.answer({ result: { type: "error" }, update: () => Promise.resolve() } satisfies Answer);
  await screen.findByText(/That didn't go through/);
  await undo();
  expect(await screen.findByRole("button", { name: /Clay/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit picture 1 of 1: bowl" })).toBeInTheDocument();
});
