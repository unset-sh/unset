// The search palette, in the dialog and in the top bar: it lists the people found for the words typed now and the
// actions of the page open now, whatever it listed before, and the keyboard moves over those rows alone.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

const person = (name: string) => ({
  did: `did:plc:${name.toLowerCase().padEnd(24, "2")}`,
  handle: `${name.toLowerCase()}.example.com`,
  displayName: name,
});
/** Who is found for which words; any others get the refusal of a search that cannot be had. */
const FOUND: Record<string, readonly string[]> = { mar: ["Marvin", "Mara", "Mar"], mart: ["Martin"], martyn: [] };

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

/** A signed-in tab with the palette open in one of its two forms. */
async function opened(form: string, path = "/settings/appearance") {
  const tab: Page = await browser.newPage();
  await tab.route("**/search/people?*", (route) => {
    const names = FOUND[new URL(route.request().url()).searchParams.get("q") ?? ""];
    return names === undefined
      ? route.fulfill({ status: 503, json: { error: "people.unavailable" } })
      : route.fulfill({ json: { results: names.map(person) } });
  });
  await signIn(tab, ADA);
  await tab.goto(`${ORIGIN}${path}`);
  const bar = tab.getByRole("search");
  if (form === "dialog") {
    // The keys work once the page's script runs, which the hint in the bar shows.
    await expect(bar.locator("kbd").first()).toBeVisible();
    await tab.keyboard.press("ControlOrMeta+k");
  }
  const palette = form === "dialog" ? tab.getByRole("dialog", { name: "Search unset" }) : bar;
  const field = palette.getByRole("combobox");
  await field.click();
  return { tab, palette, field, people: palette.getByRole("group", { name: "People" }).getByRole("option") };
}

for (const form of ["dialog", "bar"]) {
  test(`people found for earlier words leave the ${form} with them`, async () => {
    const { tab, palette, field, people } = await opened(form);
    await field.fill("mar");
    // A name typed in full comes first, and is what Enter opens.
    await expect(people).toHaveText([/@mar\.example/, /@marvin\./, /@mara\./, "People named “mar”"]);
    await expect(people.first()).toHaveAttribute("aria-selected", "true");
    await expect(palette.getByRole("status")).toHaveText("16 results");
    await field.press("ArrowDown");
    await expect(people.nth(1)).toHaveAttribute("aria-selected", "true");

    await field.fill("mart");
    await expect(palette.getByText("Searching people…")).toBeVisible();
    await expect(people).toHaveText(["People named “mart”"]);
    // The exact name found for "mar" no longer holds its group above a page that matches.
    await expect(palette.getByRole("option").first()).toHaveText(/^\s*Notifications settings\s*$/);
    await expect(palette.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
    await expect(palette.getByRole("status")).toHaveText("10 results");
    await expect(people).toHaveText([/@martin\./, "People named “mart”"]);
    await expect(palette.locator("[data-selected]")).toHaveCount(1);
    await expect(people.first()).toHaveAttribute("aria-selected", "true");

    await field.fill("marty");
    await expect(palette.getByText("People search is not answering right now.")).toBeVisible();
    await expect(people).toHaveText(["People named “marty”"]);
    await expect(palette.getByRole("option").first()).toHaveText(/^\s*Account settings\s*$/);
    await expect(palette.getByRole("status")).toHaveText("4 results");

    await field.fill("martyn");
    await expect(palette.getByText("Searching people…")).toBeVisible();
    await expect(palette.getByText("Searching people…")).toBeHidden();
    await expect(people).toHaveText(["People named “martyn”"]);
    await expect(palette.getByRole("option").first()).toHaveText(/^\s*Name and picture settings\s*$/);
    await expect(palette.getByRole("status")).toHaveText("3 results");

    await field.fill("mar");
    await expect(people).toHaveText([/@mar\.example/, /@marvin\./, /@mara\./, "People named “mar”"]);
    // Actions alone: neither people nor the web, whose words are gone.
    await field.fill(">theme");
    await expect(palette.getByRole("option")).toHaveText([/theme\s*$/, /theme\s*$/, /theme\s*$/]);
    await tab.close();
  });

  test(`a page's own action leaves the ${form} with its page`, async () => {
    const { tab, palette, field } = await opened(form, "/home");
    const add = palette.getByRole("option", { name: "Add a card" });
    // The client's own way there and back, so the palette and its words stay.
    await tab.evaluate((href) => {
      const link = Object.assign(document.createElement("a"), { href });
      document.body.append(link);
      link.click();
      link.remove();
    }, `/me/@${ADA.handle}`);
    await expect(tab).toHaveURL(/\/me\/@/);
    await field.fill("add");
    await expect(add).toHaveCount(1);
    await field.fill("dark");
    await expect(add).toHaveCount(0);
    await field.fill("add");
    await expect(add).toHaveCount(1);
    await tab.goBack();
    await expect(tab).toHaveURL(`${ORIGIN}/home`);
    await expect(tab).toHaveTitle(/^Dashboard/);
    if (form === "bar") await field.focus();
    await expect(field).toHaveValue("add");
    await expect(palette.getByRole("option", { name: "Dark theme" })).toBeVisible();
    await expect(add).toHaveCount(0);
    await expect(palette.locator("[data-selected]")).toHaveCount(1);
    await tab.close();
  });

  test(`moving down the actions in the ${form} never scrolls back to their heading`, async () => {
    const { tab, palette, field } = await opened(form, `/me/@${ADA.handle}`);
    await field.fill(">");
    await expect(palette.getByRole("option", { name: "Add a card" })).toBeVisible();
    await expect(palette.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
    await tab.evaluate(() => {
      const scrolled: string[] = [];
      Object.assign(window, { scrolled });
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this.getAttribute("role") ?? "");
      };
    });
    const count = await palette.getByRole("option").count();
    for (let at = 1; at < count; at += 1) {
      await field.press("ArrowDown");
      await expect(palette.getByRole("option").nth(at)).toHaveAttribute("aria-selected", "true");
    }
    const scrolled = await tab.evaluate(() => (window as unknown as { scrolled: string[] }).scrolled);
    expect(new Set(scrolled)).toEqual(new Set(["option"]));
    await tab.close();
  });
}
