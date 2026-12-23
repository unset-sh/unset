// The order of the cards on the real editor page: one move is one step in reading order, and a resize or a delete
// passes no card over another. The board is the desktop's; a phone's is checked in a browser (e2e/phone/phone.e2e.ts).
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" }, route: {} },
}));

type Props = Parameters<typeof Page>[1];
/** Links cards of mixed sizes, each named by its one link, at the places the editor gave them as they were added. */
const CARDS = [
  ["one", { x: 0, y: 0, w: 2, h: 1 }],
  ["two", { x: 2, y: 0, w: 1, h: 2 }],
  ["three", { x: 3, y: 0, w: 2, h: 2 }],
  ["four", { x: 0, y: 2, w: 2, h: 2 }],
  ["five", { x: 2, y: 2, w: 2, h: 1 }],
] as const;
const data = {
  profile: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.unset.test" },
  name: "Ada",
  cards: CARDS.map(([label, layout], index) => ({
    kind: "links",
    rkey: `3jzfcijpj2z2${"abcde"[index]}`,
    cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
    items: [{ uri: "https://example.com/", label }],
    layout,
  })),
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
};

const cards = () => screen.getAllByRole("article");
const order = () => cards().map((card) => CARDS.find(([label]) => within(card).queryByText(label))?.[0]);
const card = (label: string) => cards()[order().indexOf(label as "one")] as HTMLElement;
const press = (label: string, key: string, init: KeyboardEventInit = {}) => {
  card(label).focus();
  return fireEvent.keyDown(card(label), { key, ...init });
};
const opened = () => render(Page, { props: { data, form: null } as unknown as Props });

test("Alt and up moves a card one place earlier, says where it is, and keeps focus on it", async () => {
  opened();
  expect(order()).toEqual(["one", "two", "three", "four", "five"]);
  await press("four", "ArrowUp", { altKey: true });
  await waitFor(() => expect(order()).toEqual(["one", "two", "four", "three", "five"]));
  expect(card("four")).toHaveFocus();
  await screen.findByText(/^Card moved earlier, now card 3:/);
  await press("two", "ArrowDown", { altKey: true });
  await waitFor(() => expect(order()).toEqual(["one", "four", "two", "three", "five"]));
});

test("a card's menu turns a step off only at the first and the last card", async () => {
  opened();
  for (const label of ["one", "two", "three", "four", "five"]) {
    await fireEvent.keyDown(within(card(label)).getByRole("button", { name: /actions$/ }), { key: "Enter" });
    await fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Move" }), { key: "ArrowRight" });
    const earlier = await screen.findByRole("menuitem", { name: /^Move earlier/ });
    const later = screen.getByRole("menuitem", { name: /^Move later/ });
    expect(earlier.getAttribute("aria-disabled") === "true", `${label} earlier`).toBe(label === "one");
    expect(later.getAttribute("aria-disabled") === "true", `${label} later`).toBe(label === "five");
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  }
});

test("a resized card keeps its place in the order, and a deleted one leaves the rest in theirs", async () => {
  opened();
  await press("one", "ArrowRight", { shiftKey: true });
  await press("four", "ArrowDown", { shiftKey: true });
  await press("two", "ArrowRight", { shiftKey: true });
  await waitFor(() => expect(card("two")).toHaveAccessibleName(/2 wide, 2 tall/));
  expect(order()).toEqual(["one", "two", "three", "four", "five"]);
  await press("one", "Delete");
  await waitFor(() => expect(order()).toEqual(["two", "three", "four", "five"]));
});
