// unset.sh with JavaScript off: missing pages, sign-in, adding a picture, the safety menu and the page's look, as a Tor Browser user on
// "Safest" would use them. Runs against deploy/environments/chatbrowser with members 4 and 5 (e2e/members.ts). Every
// page visited has each of its forms checked against the server and is checked by axe in both themes. Failures leave
// screenshots in .agents/artifacts/no-js/.
import { expect, type Browser, type BrowserContext, type Page, test } from "@playwright/test";
import { checkPage } from "./checks.ts";
import { jpegWithMetadata, METADATA_MARK } from "./picture.ts";

const WEB = "https://local.unset.sh";
const env = (key: string) => process.env[key] ?? "";

type Member = { readonly handle: string; readonly password: string; context?: BrowserContext; page?: Page };
const dana: Member = { handle: env("MEMBER_4_HANDLE"), password: env("MEMBER_4_PASSWORD") };
const eli: Member = { handle: env("MEMBER_5_HANDLE"), password: env("MEMBER_5_PASSWORD") };

test.afterAll(async () => {
  await dana.context?.close();
  await eli.context?.close();
});

test("1. An unknown page and an unknown profile answer 404 with a way home", async ({ page }) => {
  for (const path of ["/no-such-page", "/@nobody-here.pds.local.unset.sh"]) {
    const response = await page.goto(`${WEB}${path}`);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to the home page" })).toBeVisible();
    await checkPage(page, `404 ${path}`);
  }
});

/**
 * Signs in with JavaScript off. unset's own pages (the form, the return, the setup gate) run without it; the PDS's
 * sign-in page is the member's server's, not unset's, so when it needs JavaScript the test records that and types the
 * password in a browser with it on, then brings the PDS's answer back to the browser without it.
 */
async function signIn(browser: Browser, member: Member, checked: boolean): Promise<Page> {
  const check = async (page: Page, name: string) => {
    if (checked) await checkPage(page, name);
  };
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${WEB}/login`);
  await check(page, "sign-in");
  await page.getByRole("textbox").first().fill(member.handle);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/pds\.local\.unset\.sh/u);
  const authorize = page.url();

  const password = page.locator("input[type=password]");
  const usable = await password
    .waitFor({ state: "visible", timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  let returnTo: string;
  if (usable) {
    returnTo = await passPds(page);
  } else {
    test.info().annotations.push({
      type: "pds-needs-javascript",
      description: "The PDS's sign-in page shows no password field with JavaScript off; typed with it on instead.",
    });
    const helper = await browser.newContext({ javaScriptEnabled: true });
    await helper.addCookies(await context.cookies());
    const helperPage = await helper.newPage();
    await helperPage.goto(authorize);
    returnTo = await passPds(helperPage, member);
    await helper.close();
  }

  await page.goto(returnTo);
  await expect(page).toHaveURL((url) => url.origin === WEB && !url.pathname.startsWith("/login"));
  const agree = page.getByRole("button", { name: "Agree and continue" });
  if (await agree.isVisible()) {
    await check(page, "setup terms");
    await agree.click();
    await expect(agree).toBeHidden();
  }
  await page.goto(`${WEB}/me/bookmarks`);
  await expect(page, "a page only members reach opens: the browser is signed in").toHaveURL(`${WEB}/me/bookmarks`);
  await member.context?.close();
  member.context = context;
  member.page = page;
  return page;

  /**
   * Types the password and allows unset, then answers the address the PDS sent back to, without following it. The
   * PDS reaches unset's callback through a redirect, which Playwright's routes don't see, so Chromium's Fetch domain
   * holds that request instead and fails it: the code stays unspent for the browser without JavaScript.
   */
  async function passPds(on: Page, who: Member = member): Promise<string> {
    let back: string | undefined;
    const cdp = await on.context().newCDPSession(on);
    cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
      back ??= request.url;
      void cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" });
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: `${WEB}/auth/callback*`, requestStage: "Request" }] });
    await on.locator("input[type=password]").fill(who.password);
    await on.getByRole("button", { name: /sign in/iu }).click();
    const consent = on.getByRole("button", { name: /authorize|accept|allow/iu });
    await expect.poll(async () => back !== undefined || (await consent.isVisible())).toBe(true);
    if (back === undefined) await consent.click();
    await expect.poll(() => back).toBeDefined();
    return back ?? "";
  }
}

/** The member's page signed in by an earlier test in this worker, or signed in now: a failed test restarts the worker. */
async function signedIn(browser: Browser, member: Member): Promise<Page> {
  return member.page ?? (await signIn(browser, member, false));
}

test("2. Sign-in reaches the member's PDS and returns signed in", async ({ browser }) => {
  await signIn(browser, eli, true);
  await checkPage(await signIn(browser, dana, true), "home");
});

test("3. A picture added with the plain form is warned about and kept without its metadata", async ({ browser }) => {
  const page = await signedIn(browser, dana);
  await page.goto(`${WEB}/me/pictures`);
  await checkPage(page, "pictures");
  // Playwright's text queries skip <noscript>, whose content shows only with script off, as here.
  const notes = await page.locator("noscript").evaluateAll((all) => all.map((note) => note.textContent ?? ""));
  expect(notes.join(" "), "the warning that metadata isn't stripped without JavaScript").toMatch(
    /location\s+and\s+camera\s+details/iu,
  );
  expect(notes.join(" "), "adding a picture works without JavaScript").not.toMatch(/needs JavaScript/iu);
  const chooser = page.locator("form input[type=file]");
  await expect(chooser, "the pictures page has a form that sends a file without JavaScript").toBeVisible();
  await chooser.setInputFiles({ name: "holiday.jpg", mimeType: "image/jpeg", buffer: jpegWithMetadata() });
  await chooser.locator("xpath=ancestor::form").locator("button[type=submit], input[type=submit]").first().click();
  await expect(page.getByRole("status").filter({ hasText: "Added to your pictures" })).toBeVisible();

  const src = await page.locator("main li img[src*='images/']").first().getAttribute("src");
  expect(src).not.toBeNull();
  const kept = await page.goto(new URL(src ?? "", page.url()).href);
  expect(kept?.status()).toBe(200);
  const bytes = (await kept?.body()) ?? Buffer.alloc(0);
  expect(bytes.includes(METADATA_MARK)).toBe(false);
});

async function eliPage(page: Page) {
  await page.goto(`${WEB}/@${eli.handle}`);
  return page.getByRole("button", { name: /^More for / });
}

test("4. Mute, block and report through the native menu and plain forms", async ({ browser }) => {
  await signedIn(browser, eli);
  const page = await signedIn(browser, dana);
  const more = await eliPage(page);
  await checkPage(page, "profile with safety menu");

  await more.click();
  const menu = page.locator("[popover]:popover-open");
  await expect(menu).toBeVisible();
  await menu.getByRole("button", { name: "Mute" }).click();
  await expect(page.getByRole("status").filter({ hasText: "is muted" })).toBeVisible();
  await more.click();
  await menu.getByRole("button", { name: "Unmute" }).click();
  await expect(page.getByRole("status").filter({ hasText: "is unmuted" })).toBeVisible();

  await more.click();
  await menu.getByRole("link", { name: "Block" }).click();
  await expect(page).toHaveURL(/[?&]confirm=block/u);
  await checkPage(page, "block, asking");
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "is blocked" })).toBeVisible();
  await more.click();
  await menu.getByRole("button", { name: "Unblock" }).click();
  await expect(page.getByRole("status").filter({ hasText: "is unblocked" })).toBeVisible();

  await more.click();
  await menu.getByRole("link", { name: "Report" }).click();
  await expect(page).toHaveURL(/[?&]confirm=report/u);
  await checkPage(page, "report form");
  const report = page.getByRole("region", { name: /^Report / });
  await expect(report.getByLabel("Spam"), "the browser asks for a reason before posting").toHaveAttribute("required");
  await report.getByLabel("Spam").check();
  await report.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your report was sent" })).toBeVisible();
});

test("5. A colour and a theme are chosen from their words or their radio, and an unchanged save says so", async ({
  browser,
}) => {
  const page = await signedIn(browser, dana);
  await page.goto(`${WEB}/settings/appearance`);
  await checkPage(page, "appearance");
  // By element, as in test 3: text queries skip <noscript>.
  await expect(page.getByRole("region", { name: "Your page's look" }).locator("noscript > p")).toBeVisible();
  const save = page.getByRole("button", { name: "Save your page's look" });
  await page.getByText("Orange", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "Orange" })).toBeChecked();
  await page.getByRole("radio", { name: /^Classic/ }).click();
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Your page shows it now." })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Orange" })).toBeChecked();
  await expect(page.getByRole("radio", { name: /^Classic/ })).toBeChecked();
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "No changes." })).toBeVisible();
  await page.getByText("Light background").click();
  await expect(page.getByRole("radio", { name: /^Light/ })).toBeChecked();

  await page.goto(`${WEB}/settings/accessibility`);
  await checkPage(page, "accessibility");
  await page.getByRole("radio", { name: "Larger", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Larger", exact: true })).toBeChecked();
});
