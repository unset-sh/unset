// The visitor's page at the root with JavaScript off: what it asks for, where it leads, and its mountains, which must
// really be drawn on each screen and in each theme.
import { expect, type Page, test } from "@playwright/test";
import { checkPage } from "./checks.ts";
import { HEADLINE } from "../../src/lib/components/welcome/introduction.ts";

const WEB = "https://local.unset.sh";

test("A visitor reads the page and goes to sign in, and no other site is asked for anything", async ({ page }) => {
  const asked = new Set<string>();
  page.on("request", (request) => asked.add(new URL(request.url()).origin));
  await page.goto(`${WEB}/`);
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  await expect(page.locator("form, input, button")).toHaveCount(0);
  await checkPage(page, "visitor");
  expect([...asked]).toEqual([WEB]);
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
});

/** How much of the space between the sign-in link and the footer stands out from the page's ground, from 0 to 1. */
async function drawnShare(page: Page): Promise<number> {
  const link = await page.getByRole("link", { name: "Sign in" }).boundingBox();
  const footer = await page.getByRole("contentinfo").boundingBox();
  const size = page.viewportSize();
  if (link === null || footer === null || size === null) throw new Error("the page has no sign-in link or no footer");
  const top = link.y + link.height + 8;
  const shot = await page.screenshot({ clip: { x: 0, y: top, width: size.width, height: footer.y - top } });
  // Pixels are read in a page of their own, since this one runs no script.
  const reader = await page.context().browser()?.newPage({ javaScriptEnabled: true });
  if (reader === undefined) throw new Error("reading pixels needs the test's own browser");
  try {
    return await reader.evaluate(async (png) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no canvas");
      context.drawImage(picture, 0, 0);
      const { data } = context.getImageData(0, 0, picture.width, picture.height);
      const ground = data[0] ?? 0;
      let drawn = 0;
      for (let at = 0; at < data.length; at += 4) if (Math.abs((data[at] ?? 0) - ground) > 64) drawn += 1;
      return drawn / (data.length / 4);
    }, shot.toString("base64"));
  } finally {
    await reader.close();
  }
}

for (const [screen, viewport] of [
  ["phone", { width: 390, height: 844 }],
  ["desktop", { width: 1440, height: 960 }],
] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`The mountains are drawn from one picture on a ${screen} in the ${colorScheme} theme`, async ({ browser }) => {
      const context = await browser.newContext({ viewport, colorScheme, javaScriptEnabled: false });
      const page = await context.newPage();
      const pictures: string[] = [];
      // The logo and the site icon are SVGs; the mountains are the page's only other picture.
      page.on("requestfinished", (request) => {
        if (request.resourceType() === "image" && !request.url().endsWith(".svg")) pictures.push(request.url());
      });
      await page.goto(`${WEB}/`, { waitUntil: "networkidle" });
      expect(pictures).toHaveLength(1);
      expect(await drawnShare(page)).toBeGreaterThan(0.1);
      await context.close();
    });
  }
}
