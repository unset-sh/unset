// A member who asked for less motion, on their device or in our settings: the welcome page's globe stands still and
// nothing on a page animates. The same looks without that wish see motion, so a page that never moved cannot pass.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
test.beforeAll(async () => {
  members = await startMembers();
  browser = await chromium.launch(members.site.launch);
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

/** Ada's tab, with the wish made nowhere, on the device, or as Settings, Accessibility keeps it (lib/accessibility.ts). */
async function tabOf(asked: "nowhere" | "device" | "settings") {
  const reducedMotion = asked === "device" ? "reduce" : "no-preference";
  const context = await browser.newContext({ reducedMotion });
  if (asked === "settings")
    await context.addCookies([{ name: "__Host-access", value: "reduce-motion", url: ORIGIN, secure: true }]);
  const page = await context.newPage();
  await signIn(page, ADA);
  return page;
}

/** The welcome page's globe as drawn now, once there is something to see. */
async function globeOn(page: Page) {
  await page.goto(`${ORIGIN}/`);
  const globe = page.locator("canvas");
  await expect(globe).toBeVisible();
  const drawn = () => globe.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const blank = () =>
    globe.evaluate((canvas: HTMLCanvasElement) => {
      const empty = document.createElement("canvas");
      [empty.width, empty.height] = [canvas.width, canvas.height];
      return empty.toDataURL() === canvas.toDataURL();
    });
  await expect.poll(blank).toBe(false);
  return { drawn, first: await drawn() };
}

/** What on the page takes longer than an instant to change or runs an animation, by tag and slot. */
const moving = (page: Page) =>
  page.evaluate(() => {
    const longest = (times: string) => Math.max(...times.split(",").map((time) => Number.parseFloat(time)));
    return [...document.querySelectorAll("*")]
      .filter((element) => {
        const { transitionDuration, animationDuration, animationName } = getComputedStyle(element);
        return longest(transitionDuration) > 0.001 || (animationName !== "none" && longest(animationDuration) > 0.001);
      })
      .map((element) => `${element.localName} ${element.getAttribute("data-slot") ?? ""}`.trim());
  });

test("the welcome page's globe turns when nobody asked for less motion", async () => {
  const page = await tabOf("nowhere");
  const { drawn, first } = await globeOn(page);
  await expect.poll(drawn).not.toBe(first);
  await expect(page.locator(".motion-control")).toBeVisible();
});

for (const asked of ["device", "settings"] as const) {
  test(`the globe stands still for a member who asked for less motion: ${asked}`, async () => {
    const page = await tabOf(asked);
    const { drawn, first } = await globeOn(page);
    await page.waitForTimeout(2_000);
    expect(await drawn()).toBe(first);
    await expect(page.locator(".motion-control")).toBeHidden();
  });

  for (const path of ["/", "/settings/profile"])
    test(`nothing on ${path} takes its time to change for a member who asked for less motion: ${asked}`, async () => {
      const [full, reduced] = [await tabOf("nowhere"), await tabOf(asked)];
      for (const page of [full, reduced]) {
        await page.goto(`${ORIGIN}${path}`);
        await expect(page.getByRole("button").first()).toBeVisible();
      }
      expect(await moving(full)).not.toEqual([]);
      expect(await moving(reduced)).toEqual([]);
    });
}
