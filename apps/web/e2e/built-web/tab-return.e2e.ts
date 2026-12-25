// The shell reads its bell again by itself, when a tab is shown again and after a navigation. A read that fails leaves
// the page as it is, with what the member typed. The form here asks nothing before it is left, so nothing else saves it.
import { type Browser, type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, show, signIn, startMembers } from "./members.ts";

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
test.beforeAll(async () => {
  members = await startMembers();
  members.setupDone = true;
  browser = await chromium.launch(members.site.launch);
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

let context: BrowserContext;
let tab: Page;
test.beforeEach(async () => {
  context = await browser.newContext();
  tab = await context.newPage();
  await tab.clock.install();
  await signIn(tab, ADA);
});
test.afterEach(() => context.close());

const FORM = "/communities/new";
const TYPED = "Typed and not saved";
const words = () => tab.getByRole("textbox", { name: "Description" });
/**
 * Opens a page and waits until its scripts run: only they write the search field's shortcut. Before that a link opens a
 * document, and the shell takes the bell for as new as the moment it starts, whatever the clock said when it was read.
 */
async function open(path: string) {
  await tab.goto(ORIGIN + path);
  await expect(tab.getByText(/^(⌘|Ctrl)$/).first()).toBeVisible();
}
/** The shell's own read of the page, and what SvelteKit asks when that fails. */
const DATA = /__data\.json\?.*invalidated=(01|1$)/;
/** Long enough for the bell to be old, and for a page that was given up to be gone. */
const later = () => tab.clock.setSystemTime(Date.now() + 61_000);
const settled = () => tab.waitForTimeout(1500);

const FAILURES = {
  "the connection is cut": { cut: () => context.setOffline(true), mend: () => context.setOffline(false) },
  "the data request is answered 503": {
    cut: () => tab.route(DATA, (route) => route.fulfill({ status: 503, body: "unavailable" })),
    mend: () => tab.unroute(DATA),
  },
} as const;

for (const [what, { cut, mend }] of Object.entries(FAILURES)) {
  test(`a tab shown again while ${what} keeps its page and words, and reads again once it can`, async () => {
    await open(FORM);
    await words().fill(TYPED);
    await later();
    await cut();
    const asked = tab.waitForRequest(DATA);
    await show(tab);
    await asked;
    await settled();
    await expect(tab).toHaveURL(ORIGIN + FORM);
    await expect(words()).toHaveValue(TYPED);

    await mend();
    const answered = tab.waitForResponse(DATA);
    await show(tab);
    expect((await answered).status()).toBe(200);
    await expect(words()).toHaveValue(TYPED);
  });
}

/** Opens the form by its link with an old bell, whose read waits until the words are typed and `then` was done. */
async function typedDuringRead(then: () => Promise<unknown> | void) {
  await open("/communities");
  await later();
  let go = () => {};
  const typed = new Promise<void>((done) => (go = done));
  await tab.route(DATA, async (route) => {
    await typed;
    await route.fallback();
  });
  const asked = tab.waitForRequest(DATA);
  await tab.getByRole("link", { name: "Start a community" }).first().click();
  await asked;
  await words().fill(TYPED);
  await then();
  go();
  await settled();
}

test("a navigation whose bell cannot be read keeps the page it opened, and the words typed meanwhile", async () => {
  await tab.route(DATA, (route) => route.abort("internetdisconnected"));
  await typedDuringRead(() => undefined);
  await expect(tab).toHaveURL(ORIGIN + FORM);
  await expect(words()).toHaveValue(TYPED);
});

test("a session found ended by the bell's read waits for the member's next action", async () => {
  await typedDuringRead(() => members.endSessions());
  await expect(tab).toHaveURL(ORIGIN + FORM);
  await expect(words()).toHaveValue(TYPED);
  await tab.getByRole("textbox", { name: "Name" }).fill("Shore walks");
  await tab.getByRole("textbox", { name: "Address" }).fill("shore-walks");
  await tab
    .getByRole("main")
    .getByRole("button", { name: /community/ })
    .click();
  await expect(tab).toHaveURL(/\/login/);
});

test("a tab shown again after its session ended still leaves for the signed-out page", async () => {
  await open(FORM);
  await words().fill(TYPED);
  await later();
  members.endSessions();
  await show(tab);
  await expect(tab).toHaveURL(`${ORIGIN}/signed-out`);
});
