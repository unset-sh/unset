// The buttons on the cards of a member's own page, pressed where a finger or a mouse presses them: nothing may lie over
// one, whatever the card's kind and size, on a wide and a narrow board, in both reading directions.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import type { OwnedCard } from "../../src/lib/card-board/cards.ts";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
test.beforeAll(async () => {
  members = await startMembers();
  members.cards = CARDS;
  browser = await chromium.launch(members.site.launch);
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

const cid = "bafyreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
const at = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const link = { uri: "https://example.com/", label: "A place with quite a long name", description: "What is there" };
const project = { title: "A project with a long name", tag: "2026", description: "What it is", uri: link.uri };
const image = { image: { uri: `at://${ADA.did}/sh.unset.image/one`, cid }, alt: "A picture" };

/** A card without the keys the API gives it. */
type Unsaved = OwnedCard extends infer Card ? (Card extends OwnedCard ? Omit<Card, "rkey" | "cid"> : never) : never;

/** Every kind at its least size, most with an audience of their own, and beside them some that follow the page. */
const CARDS = (
  [
    { kind: "links", items: [link, link], layout: at(0, 0, 1, 1), visibility: "chosen" },
    { kind: "links", items: [link, link], layout: at(1, 0, 1, 1) },
    {
      kind: "contact",
      heading: "Write to me",
      buttons: [{ type: "link", uri: link.uri }],
      layout: at(2, 0, 1, 1),
      visibility: "only-me",
    },
    { kind: "skills", items: ["Riding", "Repairs"], layout: at(3, 0, 1, 1), visibility: "followers" },
    { kind: "projects", items: [project], layout: at(4, 0, 1, 1), visibility: "chosen" },
    {
      kind: "text",
      text: "A heading that runs to the end of its line and further",
      layout: at(0, 1, 2, 1),
      visibility: "only-me",
    },
    {
      kind: "code",
      surface: "outlined",
      fileName: "a-file-with-a-long-name.ts",
      language: "ts",
      text: "const a = 1;\n",
      layout: at(2, 1, 2, 1),
      visibility: "friends",
    },
    {
      kind: "pictures",
      surface: "outlined",
      images: [image],
      layout: at(4, 1, 1, 1),
      visibility: "only-me",
    },
    {
      kind: "pictures",
      surface: "outlined",
      images: [image, image, image],
      show: "carousel",
      layout: at(0, 2, 2, 2),
      visibility: "chosen",
    },
    {
      kind: "article",
      uri: link.uri,
      title: "An article with a title of some length",
      layout: at(2, 2, 2, 1),
      visibility: "only-me",
    },
    {
      kind: "embed",
      surface: "outlined",
      uri: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
      layout: at(2, 3, 2, 1),
      visibility: "followers",
    },
    {
      kind: "links",
      items: [link, link, link],
      show: "icons",
      layout: at(0, 4, 2, 2),
      visibility: "only-me",
    },
    { kind: "unknown", layout: at(4, 2, 1, 1), visibility: "only-me" },
  ] satisfies Unsaved[]
).map((card, index): OwnedCard => ({ ...card, rkey: `card${index}`, cid }));

const SCREENS = {
  "a desktop": { viewport: { width: 1280, height: 900 } },
  "a tablet": { viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true },
  "a phone": { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  "a small phone": { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true },
};

/** Ada's own page on such a screen, read in that direction. */
async function editorOn(screen: keyof typeof SCREENS, direction: "ltr" | "rtl") {
  const context = await browser.newContext(SCREENS[screen]);
  const page = await context.newPage();
  await signIn(page, ADA);
  await page.goto(`${ORIGIN}/me/@${ADA.handle}`);
  await expect(page.locator("[data-board-cell]")).toHaveCount(CARDS.length);
  await page.evaluate((dir) => document.documentElement.setAttribute("dir", dir), direction);
  return page;
}

/**
 * What a press on the middle of each control of the cell at `index` would reach instead of it, by the control's name. A
 * picture fills its card with the other controls on it, so it is left out here and below. The actions button takes no
 * press on a desktop until its card is hovered.
 */
const coveredIn = (page: Page, index: number) =>
  page
    .locator("[data-board-cell]")
    .nth(index)
    .evaluate((cell) => {
      const named = (element: Element) =>
        `${element.localName} ${element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 30) ?? ""}`;
      const covered: string[] = [];
      for (const control of cell.querySelectorAll("button, a[href], input, select, textarea, [role=button]")) {
        // A code card is only drawn here: the editor opens it from its menu.
        if (control.closest("[inert]")) continue;
        if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        control.scrollIntoView({ block: "center", inline: "center" });
        const { left, top, width, height } = control.getBoundingClientRect();
        if (width < 2 || height < 2 || width > 0.9 * cell.clientWidth) continue;
        if (getComputedStyle(control).pointerEvents === "none") continue;
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        if (hit !== null && (control.contains(hit) || hit.closest("label")?.control === control)) continue;
        covered.push(
          `${cell.getAttribute("aria-label") ?? ""}: ${named(control)} under ${hit === null ? "nothing" : (hit.outerHTML.split(">")[0] ?? "")}`,
        );
      }
      return covered;
    });

for (const screen of Object.keys(SCREENS) as (keyof typeof SCREENS)[]) {
  for (const direction of ["ltr", "rtl"] as const) {
    test(`on ${screen}, read ${direction}, every control of a card takes the press on its middle`, async () => {
      const page = await editorOn(screen, direction);
      const covered: string[] = [];
      for (let index = 0; index < CARDS.length; index += 1) {
        const cell = page.locator("[data-board-cell]").nth(index);
        await cell.hover({ position: { x: 20, y: 60 }, force: true });
        covered.push(...(await coveredIn(page, index)));
        // Selected, the card has its corners and edges too.
        await cell.focus();
        covered.push(...(await coveredIn(page, index)).map((what) => `selected: ${what}`));
      }
      expect(covered).toEqual([]);
      await page.context().close();
    });

    test(`on ${screen}, read ${direction}, a card's audience lies over none of its controls`, async () => {
      const page = await editorOn(screen, direction);
      const badges = page.locator("[data-card-audience]");
      await expect(badges).toHaveCount(CARDS.filter((card) => card.visibility !== undefined).length);
      const over = await badges.evaluateAll((all) =>
        all.flatMap((badge) => {
          const cell = badge.closest("[data-board-cell]");
          const box = badge.getBoundingClientRect();
          const card = cell?.getBoundingClientRect();
          if (!cell || !card || box.left < card.left || box.right > card.right) return ["a badge wider than its card"];
          return [...cell.querySelectorAll("button, a[href], input, select, textarea, [role=button]")]
            .filter((control) => {
              const { left, right, top, bottom } = control.getBoundingClientRect();
              const [width, whole] = [right - left, 0.9 * card.width];
              return (
                width > 1 &&
                width < whole &&
                left < box.right &&
                right > box.left &&
                top < box.bottom &&
                bottom > box.top
              );
            })
            .map((control) => `${badge.textContent} over ${control.getAttribute("aria-label") ?? control.textContent}`);
        }),
      );
      expect(over).toEqual([]);
      await page.context().close();
    });
  }
}

for (const [name, index] of [
  ["with an audience of its own", 0],
  ["that follows the page", 1],
] as const) {
  for (const screen of ["a desktop", "a phone"] as const) {
    test(`on ${screen}, a press on the middle of the button of a card ${name} opens its menu`, async () => {
      const page = await editorOn(screen, "ltr");
      const cell = page.locator("[data-board-cell]").nth(index);
      await cell.scrollIntoViewIfNeeded();
      const box = await cell.locator("[data-board-actions]").boundingBox();
      if (box === null) throw new Error("no button");
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await (screen === "a phone" ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      await expect(page.getByRole("menu")).toBeVisible();
      await page.context().close();
    });
  }
}
