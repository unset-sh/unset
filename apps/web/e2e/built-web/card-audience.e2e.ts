// Who sees each card, chosen from its menu on the real editor. A change of it moves the card to the end of the stored
// order; the page the member then opens has nothing unsaved, so every other card's menu still offers the choice.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import type { OwnedCard } from "../../src/lib/card-board/cards.ts";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

/** What the menu's row says while there is a choice, and while the card waits for a save. */
const OPEN = "Who sees this · Your page is everyone";
const LOCKED = "Who sees this (save first)";
const cid = "bafyreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
const CARDS: OwnedCard[] = ["one", "two", "three", "four"].map((text, index) => ({
  kind: "text",
  text: `Card ${text}`,
  rkey: `3jzfcijpj2z2${"abcd"[index]}`,
  cid,
  layout: { x: (index % 2) * 2, y: index < 2 ? 0 : 2, w: 2, h: 2 },
}));

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
test.beforeAll(async () => {
  members = await startMembers();
  browser = await chromium.launch(members.site.launch);
});
test.beforeEach(() => {
  members.cards = CARDS;
  members.saves.length = 0;
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

async function editor() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tab = await context.newPage();
  await signIn(tab, ADA);
  await tab.goto(`${ORIGIN}/me/@${ADA.handle}`);
  await expect(tab.getByRole("article")).toHaveCount(4);
  return tab;
}
const card = (tab: Page, words: string) => tab.getByRole("article").filter({ hasText: words });
/** Opens the audience choices of the card that says `words`; with `heading`, as the menu then names them. */
async function audience(tab: Page, words: string, heading: string) {
  await card(tab, words).click({ button: "right" });
  await tab.getByRole("menuitem", { name: heading, exact: true }).click({ timeout: 5000 });
}
const saveButton = (tab: Page) => tab.getByRole("button", { name: /^Save/ });
/** The order in which the page draws the cards. */
const shown = async (tab: Page) =>
  (await tab.getByRole("article").allInnerTexts()).map((text) => /Card \w+/.exec(text)?.[0]);

test("one card after another is narrowed, with a reload between, and nothing else is sent", async () => {
  const tab = await editor();
  const order = await shown(tab);
  for (const words of ["Card one", "Card two"]) {
    await audience(tab, words, OPEN);
    await tab.getByRole("menuitemradio", { name: "Only me" }).click();
    await expect(card(tab, words).getByText("Only me")).toBeVisible();
    await tab.reload();
    await expect(card(tab, words).getByText("Only me")).toBeVisible();
    expect(await shown(tab)).toEqual(order);
    await expect(saveButton(tab)).toHaveCount(0);
  }
  expect(members.cards.map(({ rkey }) => rkey.at(-1))).toEqual(["c", "d", "a", "b"]);
  // The save shortcut has nothing to save, and leaving asks nothing.
  let asked = 0;
  tab.on("dialog", (dialog) => ((asked += 1), void dialog.accept()));
  await card(tab, "Card three").focus();
  await tab.keyboard.press("ControlOrMeta+s");
  await tab.goto(`${ORIGIN}/settings/profile`);
  await expect(tab.getByRole("textbox", { name: "Display name" })).toBeVisible();
  expect(asked).toBe(0);
  expect(members.saves).toEqual([]);
  await tab.context().close();
});

test("a card with an unsaved change waits for the save, which the bar offers, and the save sends that card alone", async () => {
  members.cards = [...CARDS.slice(1), ...CARDS.slice(0, 1)];
  const tab = await editor();
  await card(tab, "Card two").click({ button: "right" });
  await tab.getByRole("menuitem", { name: "Style" }).click();
  await tab.getByRole("menuitemradio", { name: "Outlined" }).click();
  await expect(saveButton(tab)).toBeVisible();
  await audience(tab, "Card two", LOCKED);
  await expect(tab.getByRole("menuitemradio", { name: "Only me" })).toBeDisabled();
  await tab.keyboard.press("Escape");
  await tab.keyboard.press("Escape");
  await audience(tab, "Card three", OPEN);
  await expect(tab.getByRole("menuitemradio", { name: "Only me" })).toBeEnabled();
  await tab.keyboard.press("Escape");
  await tab.keyboard.press("Escape");
  await saveButton(tab).click();
  await expect.poll(() => members.saves).toMatchObject([{ by: ADA.handle, body: [{ rkey: CARDS[1]?.rkey }] }]);
  expect(members.saves[0]?.body).toHaveLength(1);
  await tab.context().close();
});
