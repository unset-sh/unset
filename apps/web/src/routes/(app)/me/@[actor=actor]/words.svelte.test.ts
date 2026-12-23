// What a member types in a text card is what Save sends, however soon the save follows the last key, and a save the
// API refuses says why on the card. The page and Crepe are real; SvelteKit's form submission is stood in for, so the
// test reads what was sent and answers it. jsdom has no typing, so a test changes the editable text as typing would,
// which ProseMirror reads back.
import { render, screen, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" }, route: {} },
}));

const server = vi.hoisted((): { sent: FormData[]; result: object; answer: () => Promise<unknown> } => ({
  sent: [],
  result: { type: "success" },
  answer: () => Promise.resolve(),
}));
// use:enhance, as SvelteKit runs it: the form's fields are read as it is submitted.
vi.mock("$app/forms", () => ({
  enhance: (form: HTMLFormElement, submit: import("$app/forms").SubmitFunction) => {
    const send = async (event: SubmitEvent) => {
      event.preventDefault();
      const formData = new FormData(form);
      server.sent.push(formData);
      const done = await submit({ formData, cancel: () => undefined } as never);
      await server.answer();
      await done?.({ result: server.result, update: () => server.answer() } as never);
    };
    const listener = (event: SubmitEvent) => void send(event);
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
}));

type Props = Parameters<typeof Page>[1];
const RKEY = "3jzfcijpj2z2a";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const dataWith = (text: string) => ({
  profile: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.unset.test" },
  name: "Ada",
  cards: [{ kind: "text", rkey: RKEY, cid: CID, text }],
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
});

const scrolled = vi.fn();
const scrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
afterEach(() => {
  if (scrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  else Object.defineProperty(Element.prototype, "scrollIntoView", scrollIntoView);
});
beforeEach(() => {
  scrolled.mockClear();
  Element.prototype.scrollIntoView = scrolled;
  server.sent = [];
  server.answer = () => Promise.resolve();
  server.result = { type: "success" };
});

/** The owner's page holding one text card, once its editor is there. */
async function opened(text: string) {
  const view = render(Page, { props: { data: dataWith(text), form: null } as unknown as Props });
  const words = await waitFor(
    () => {
      const found = view.container.querySelector<HTMLElement>(".ProseMirror");
      if (found === null) throw new Error("no editor yet");
      return found;
    },
    // The first import of the editor's chunks is slow on a busy machine.
    { timeout: 30_000 },
  );
  return { ...view, words };
}

/** Replaces the first paragraph's text, and returns once ProseMirror has read it: well before the editor's own report. */
async function type(words: HTMLElement, text: string) {
  (words.querySelector("p")?.firstChild as Text).data = text;
  await new Promise((done) => setTimeout(done, 0));
}

const POINTERS = {
  mouse: { before: ["pointerdown", "mousedown"], after: ["pointerup", "mouseup"] },
  finger: { before: ["pointerdown", "pointerup", "mousedown"], after: ["mouseup"] },
};
/** A press that takes focus from the words to `button`, up to where the browser would send its mouseup. */
async function pressFrom(words: HTMLElement, button: HTMLElement, pointer: keyof typeof POINTERS) {
  const send = async (types: string[]) => {
    for (const type of types) {
      button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      await tick();
    }
  };
  await send(POINTERS[pointer].before);
  words.dispatchEvent(new FocusEvent("blur", { relatedTarget: button }));
  words.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: button }));
  button.focus();
  await tick();
  return () => send(POINTERS[pointer].after);
}

/** One key going down, followed by the microtasks a browser runs before the next. */
async function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await tick();
}

test("the save key pressed right after the last letter saves that letter, and the page reopens on it", async () => {
  const first = await opened("A day.");
  await type(first.words, "A day on the coast.");
  await press(first.words, "Control", { ctrlKey: true });
  await press(first.words, "s", { ctrlKey: true });
  expect(server.sent.map((form) => form.getAll("text"))).toEqual([["A day on the coast.\n"]]);
  expect(server.sent[0]?.getAll("rkey")).toEqual([RKEY]);
  first.unmount();
  const again = await opened(server.sent[0]?.get("text") as string);
  expect(again.words).toHaveTextContent("A day on the coast.");
}, 60_000);

test("a save refused for a page from before an update keeps the words, and says to reload", async () => {
  const { words, rerender } = await opened("A day.");
  await type(words, "A day on the coast.");
  const error = messageOf("http.page_outdated");
  const form = { error, save: null };
  server.result = { type: "failure", status: 409, data: form };
  server.answer = () => rerender({ form });
  await press(words, "s", { ctrlKey: true });
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(error));
  expect(error).toContain("reload the page");
  expect(words).toHaveTextContent("A day on the coast.");
  expect(words.isConnected).toBe(true);
}, 60_000);

test("leaving the words for the Save button takes them at once", async () => {
  const { words } = await opened("A day.");
  await type(words, "A day on the coast.");
  words.dispatchEvent(new FocusEvent("blur"));
  await tick();
  screen.getByRole("button", { name: /^Save/ }).click();
  expect(server.sent.map((form) => form.getAll("text"))).toEqual([["A day on the coast.\n"]]);
}, 60_000);

test("a picture address the API's parser refuses is said on the card, and the words stay", async () => {
  const view = await opened("A day.");
  // POST ?/save as the API answers a picture that is not one of the member's (shared/documents/save-document.ts).
  const refusal = {
    error: null,
    save: {
      saved: [],
      deleted: [],
      conflicts: [],
      unsaved: [],
      refused: [{ rkey: RKEY, index: 0, code: "image_address" }],
    },
  };
  server.answer = () => view.rerender({ data: dataWith("A day."), form: refusal } as unknown as Props);
  await type(view.words, "![x](blob:https://unset.test/1) A day.");
  await press(view.words, "Control", { ctrlKey: true });
  await press(view.words, "s", { ctrlKey: true });
  // Said twice: to a screen reader, and on screen in the "Not saved" notice.
  const said = await screen.findAllByText(/A picture in this card isn't one from your library/);
  expect(said.filter((line) => !line.classList.contains("sr-only"))).toHaveLength(1);
  expect(view.words).toHaveTextContent("A day.");
}, 60_000);

test.each(["mouse", "finger"] as const)(
  "nothing moves under a %s's press on Add a card after typing: no scroll, and the save bar waits for its end",
  async (pointer) => {
    const { words } = await opened("A day.");
    const add = screen.getByRole("button", { name: /^Add a card/ });
    const save = () => screen.queryByRole("button", { name: /^Save/ });
    await type(words, "A day on the coast.");
    const letGo = await pressFrom(words, add, pointer);
    expect(save()).toBeNull();
    await letGo();
    expect(save()).toBeVisible();
    words.focus();
    scrolled.mockClear();
    const again = await pressFrom(words, add, pointer);
    await again();
    expect(scrolled).not.toHaveBeenCalled();
    // Focus from the keyboard still brings the tile out from under the bar.
    words.focus();
    scrolled.mockClear();
    add.focus();
    expect(scrolled).toHaveBeenCalled();
  },
  60_000,
);

test.each(["mouse", "finger"] as const)(
  "a card whose words were cleared keeps its place under a %s's press, and is gone before the click",
  async (pointer) => {
    const { words } = await opened("A day.");
    const cards = () => screen.queryAllByRole("article", { name: /^Text card/ });
    await type(words, "");
    const letGo = await pressFrom(words, screen.getByRole("button", { name: /^Add a card/ }), pointer);
    expect(cards()).toHaveLength(1);
    await letGo();
    expect(cards()).toHaveLength(0);
  },
  60_000,
);

test("a press that ends in no click, as a scroll or a drag does, does not hold the save bar back", async () => {
  const { words } = await opened("A day.");
  for (const end of ["pointercancel", "pointerup"]) {
    words.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await type(words, `A day, ${end}.`);
    words.dispatchEvent(new FocusEvent("blur"));
    words.dispatchEvent(new MouseEvent(end, { bubbles: true }));
    expect(await screen.findByRole("button", { name: /^Save/ })).toBeVisible();
  }
}, 60_000);
