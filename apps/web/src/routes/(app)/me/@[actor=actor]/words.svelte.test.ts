// What a member types in a text card is what Save sends, however soon the save follows the last key, and a save the
// API refuses says why on the card. The page and Crepe are real; SvelteKit's form submission is stood in for, so the
// test reads what was sent and answers it. jsdom has no typing, so a test changes the editable text as typing would,
// which ProseMirror reads back.
import { render, screen, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { beforeEach, expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" }, route: {} },
}));

const server = vi.hoisted(() => ({
  sent: [] as FormData[],
  answer: (): Promise<unknown> => Promise.resolve(),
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
      await done?.({ result: { type: "success" }, update: () => server.answer() } as never);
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

beforeEach(() => {
  server.sent = [];
  server.answer = () => Promise.resolve();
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
  // POST ?/save as the API answers a picture that is not one of the member's (domains/profile/save-document.ts).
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
