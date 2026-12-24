// The menu that reports a card of another member's page. The page's policy refuses a style attribute it does not know, so
// the menu has to find its button without one: under it and level with its end, with and without scripts.
import { type Browser, chromium, expect, test } from "@playwright/test";
import type { OwnedCard } from "../../src/lib/card-board/cards.ts";
import { ORIGIN } from "../../src/test/built-web.ts";
import { BEN, startMembers } from "./members.ts";

const link = { uri: "https://example.com/", label: "A place" };
const cid = "bafyreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
const CARDS: OwnedCard[] = [0, 2].map((x) => ({
  kind: "links",
  items: [link],
  layout: { x, y: 0, w: 2, h: 2 },
  rkey: `3kaaaaaaaaaa${x + 2}`,
  cid,
}));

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

for (const width of [320, 1280]) {
  for (const javaScriptEnabled of [true, false]) {
    test(`at ${width} px ${javaScriptEnabled ? "with" : "without"} scripts, each card's report menu opens at its own button`, async () => {
      const context = await browser.newContext({ viewport: { width, height: 800 }, javaScriptEnabled });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.goto(`${ORIGIN}/@${BEN.handle}`);

      for (const position of CARDS.keys()) {
        const name = `Report Links card ${position + 1} of ${CARDS.length}`;
        const button = page.getByRole("button", { name, exact: true });
        await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await button.click();
        const menu = page.locator("[popover]:popover-open");
        await expect(menu).toHaveAccessibleName(name);
        const [from, box] = [await button.boundingBox(), await menu.boundingBox()];
        if (from === null || box === null) throw new Error("nothing drawn");
        expect(Math.abs(box.y - (from.y + from.height)), "under the button").toBeLessThanOrEqual(2);
        expect(Math.abs(box.x + box.width - (from.x + from.width)), "level with its end").toBeLessThanOrEqual(2);
        expect(box.x, "inside the screen").toBeGreaterThanOrEqual(0);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      }
      expect(errors).toEqual([]);
      await context.close();
    });
  }
}
