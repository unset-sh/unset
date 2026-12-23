// A card moved with the keyboard in the editor: it glides to its new place in a view transition, and moves there at once
// for a member who asked for less motion on their device or in Settings.
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { afterEach, expect, test, vi } from "vitest";
import type { OwnedCard } from "#lib/card-board/cards.ts";
import PageEditor from "./page-editor.svelte";
import { profileTarget } from "./target.ts";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/me/@ada.example.com"), data: {} } }));

/** The device's wish: jsdom has no such setting, so the browser's answer is stood in for before Svelte asks. */
const device = vi.hoisted(() => {
  const query = Object.assign(new EventTarget(), { matches: false });
  window.matchMedia = (media) => Object.assign(query, { media }) as unknown as MediaQueryList;
  return query;
});
afterEach(() => {
  device.matches = false;
  delete document.documentElement.dataset.access;
  Reflect.deleteProperty(document, "startViewTransition");
});

const cards = ["a", "b"].map((key): OwnedCard => ({
  kind: "text",
  text: `Card ${key}`,
  rkey: `card-${key}`,
  cid: `cid-${key}`,
  visibility: "public",
}));
const nothing = createRawSnippet(() => ({ render: () => "<span></span>" }));
const orderShown = () => screen.getAllByRole("article").map((card) => /Card [ab]/.exec(card.textContent)?.[0]);

test.each([
  ["nowhere", 1],
  ["on the device", 0],
  ["in Settings", 0],
])("less motion asked for %s: a moved card starts %i view transitions, and is moved", async (asked, glides) => {
  device.matches = asked === "on the device";
  if (asked === "in Settings") document.documentElement.dataset.access = "contrast reduce-motion";
  // jsdom has no view transitions; this one changes the page and draws nothing.
  const startViewTransition = vi.fn((change: () => void) => {
    change();
    return { updateCallbackDone: Promise.resolve() };
  });
  Object.assign(document, { startViewTransition });
  render(PageEditor, {
    props: {
      data: { cards, asPublic: false, profile: {}, pageLevel: "public" },
      target: profileTarget("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"),
      header: nothing,
      publicLink: nothing,
    },
  });
  // The words show once the editor has loaded its libraries, which can take longer than waitFor waits.
  await vi.dynamicImportSettled();
  await waitFor(() => expect(orderShown()).toEqual(["Card a", "Card b"]));
  await fireEvent.keyDown(screen.getAllByRole("article")[0] as HTMLElement, { key: "ArrowDown", altKey: true });
  await waitFor(() => expect(orderShown()).toEqual(["Card b", "Card a"]));
  expect(startViewTransition).toHaveBeenCalledTimes(glides);
});
