// The title of every settings page, as the server sends it to a browser without script and as a tab shows it while its
// member goes from page to page.
import { type Browser, chromium, expect, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

const HISTORY = "/settings/security/message-history";
const TITLES = [
  ["/settings", "Settings"],
  ["/settings/profile", "Name and picture"],
  ["/settings/account", "Account"],
  ["/settings/appearance", "Appearance"],
  ["/settings/accessibility", "Accessibility"],
  ["/settings/notifications", "Notifications"],
  ["/settings/search", "Search defaults"],
  ["/settings/plugins", "Plugins"],
  ["/settings/privacy", "Privacy & visibility"],
  ["/settings/blocked", "Blocked & muted"],
  ["/settings/security", "Security & access"],
  [HISTORY, "Delete message history"],
] as const;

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

test("the server names every settings page, once", async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const tab = await context.newPage();
  await signIn(tab, ADA);
  for (const [path, title] of TITLES) {
    expect((await tab.goto(`${ORIGIN}${path}`))?.status(), path).toBe(200);
    await expect(tab, path).toHaveTitle(`${title} · unset`);
    await expect(tab.locator("head title"), path).toHaveCount(1);
  }
  await context.close();
});

test("the title follows a member from page to page, and back", async () => {
  const context = await browser.newContext();
  const tab = await context.newPage();
  await signIn(tab, ADA);
  await tab.goto(`${ORIGIN}/settings`);
  await tab.evaluate(() => Object.assign(window, { sameDocument: true }));
  const nav = tab.getByRole("navigation", { name: "Settings", exact: true });
  for (const [path, title] of TITLES) {
    // Its own link shows only with chat on, which the stand-in has not.
    if (path === HISTORY)
      await tab.evaluate((href) => {
        const link = Object.assign(document.createElement("a"), { href });
        document.body.append(link);
        link.click();
        link.remove();
      }, HISTORY);
    else await nav.locator(`a[href="${path}"]`).click();
    await expect(tab).toHaveURL(`${ORIGIN}${path}`);
    await expect(tab, path).toHaveTitle(`${title} · unset`);
  }
  for (const [path, title] of TITLES.toReversed().slice(1)) {
    await tab.goBack();
    await expect(tab).toHaveURL(`${ORIGIN}${path}`);
    await expect(tab, path).toHaveTitle(`${title} · unset`);
  }
  await tab.locator('a[data-role="nav-link"][href="/home"]').first().click();
  await expect(tab).toHaveTitle("Dashboard · unset");
  // Every step was the client's own: a page loaded anew would show the server's title instead.
  expect(await tab.evaluate(() => "sameDocument" in window)).toBe(true);
  await context.close();
});
