// One browser, one account: signing out in any tab takes the account off the screen in every other tab, whether that
// tab is watching, was asleep, or is gone back to. Other browsers keep their sign-in.
import { type Browser, type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, BEN, mute, show, signIn, signOut, signOutButton, startMembers } from "./members.ts";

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

let context: BrowserContext;
let one: Page;
let two: Page;
test.beforeEach(async () => {
  members.saves.length = 0;
  members.failSignOut = false;
  context = await browser.newContext({ ignoreHTTPSErrors: true });
  [one, two] = [await context.newPage(), await context.newPage()];
  await signIn(one, ADA);
  await one.goto(`${ORIGIN}/settings/profile`);
  await expect(name(one)).toHaveValue(ADA.displayName);
});
test.afterEach(() => context.close());

const name = (tab: Page) => tab.getByRole("textbox", { name: "Display name" });
const type = (tab: Page) => name(tab).fill("Ada, typed before");

test("signing out in one tab takes every other tab to the signed-out page, typed words and all", async () => {
  const three = await context.newPage();
  await three.goto(`${ORIGIN}/settings/blocked`);
  await type(one);
  await two.goto(`${ORIGIN}/settings/account`);
  await signOutButton(two).click();
  await two.getByRole("button", { name: "Sign out anyway" }).click();
  for (const tab of [one, two, three]) {
    await tab.waitForURL(`${ORIGIN}/signed-out`);
    await expect(tab.getByRole("heading", { name: "You are signed out of unset" })).toBeVisible();
    await expect(tab.getByText(/ada/i)).toHaveCount(0);
  }
  await one.goBack();
  await expect(one).toHaveURL(/\/login/);
  await expect(one.getByText("Ada, typed before")).toHaveCount(0);
  expect(members.saves).toEqual([]);
});

test("the tab signing out says first that another tab has unsaved words, and staying keeps them", async () => {
  await type(one);
  await two.goto(`${ORIGIN}/settings/account`);
  await expect(two.getByRole("main").getByText("Signs out every tab of this browser.").first()).toBeVisible();
  await signOutButton(two).click();
  const question = two.getByRole("alertdialog", { name: "Sign out in every tab?" });
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Stay signed in" }).click();
  await expect(question).toHaveCount(0);
  await expect(signOutButton(two)).toBeFocused();
  await one.getByRole("button", { name: /^Save/ }).click();
  await expect.poll(() => members.saves).toMatchObject([{ by: ADA.handle }]);
});

test("a sign-out the server refused leaves every tab as it was", async () => {
  members.failSignOut = true;
  await two.goto(`${ORIGIN}/settings/account`);
  await signOutButton(two).click();
  await expect(two.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(two).toHaveURL(/\/logout\?/);
  await show(one);
  await expect(name(one)).toHaveValue(ADA.displayName);
});

test("opening the signed-out page while signed in moves no other tab", async () => {
  await type(one);
  const asked = one.waitForResponse(`${ORIGIN}/session`);
  await two.goto(`${ORIGIN}/signed-out`);
  expect((await asked).status()).toBe(204);
  await expect(name(one)).toHaveValue("Ada, typed before");
});

const cover = (tab: Page) => tab.getByText("Checking that you're still signed in.");

test("a tab that hears of a sign-out while the network is away is covered with its words, not emptied", async () => {
  await type(one);
  await one.evaluate(() => window.scrollTo(0, 40));
  await one.route("**/session", (route) => route.abort());
  // Opening this page tells the others, though nobody signed out.
  await two.goto(`${ORIGIN}/signed-out`);
  await expect(cover(one)).toBeVisible();
  await expect(name(one)).toBeHidden();
  await one.screenshot({ path: test.info().outputPath("covered.png") });
  await one.unroute("**/session");
  await one.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(name(one)).toHaveValue("Ada, typed before");
  await expect(cover(one)).toHaveCount(0);
  await expect(name(one)).toBeFocused();
  expect(await one.evaluate(() => window.scrollY)).toBe(40);
});

test("a tab awake again after an hour, with no network yet, shows nothing, and leaves once it is back", async () => {
  await mute(two);
  await one.clock.install();
  await one.reload();
  await signOut(two);
  await context.setOffline(true);
  await one.clock.fastForward("01:00:00");
  await expect(cover(one)).toBeVisible();
  await expect(name(one)).toBeHidden();
  await context.setOffline(false);
  await one.waitForURL(`${ORIGIN}/signed-out`);
});

test("a tab in view that missed the message finds out by itself", async () => {
  await mute(two);
  await one.clock.install();
  await one.reload();
  await expect(name(one)).toBeVisible();
  await signOut(two);
  await one.clock.runFor("02:01");
  await one.waitForURL(`${ORIGIN}/signed-out`);
});

test("a tab that missed the message leaves when it is shown again", async () => {
  await mute(two);
  await type(one);
  await signOut(two);
  await expect(name(one)).toHaveValue("Ada, typed before");
  await show(one);
  await one.waitForURL(`${ORIGIN}/signed-out`);
});

test("a tab shown again once another account signed in opens that account's own page", async () => {
  await mute(two);
  await signOut(two);
  await signIn(two, BEN);
  await show(one);
  await one.waitForURL(`${ORIGIN}/`);
  await expect(one.getByText(ADA.handle)).toHaveCount(0);
});

test("a tab in view leaves when another account signs in after the first one's session ended by itself", async () => {
  await type(one);
  members.endSessions();
  await signIn(two, BEN);
  await one.waitForURL(`${ORIGIN}/`);
  await expect(one.getByText(ADA.handle)).toHaveCount(0);
});

test("a page the same member opens leaves the words typed in another tab", async () => {
  await type(one);
  const asked = one.waitForResponse(`${ORIGIN}/session`);
  await two.goto(`${ORIGIN}/settings/blocked`);
  expect((await asked).status()).toBe(204);
  await expect(name(one)).toHaveValue("Ada, typed before");
});

test("another browser stays signed in", async () => {
  const elsewhere = await browser.newContext({ ignoreHTTPSErrors: true });
  const other = await elsewhere.newPage();
  await signIn(other, ADA);
  await other.goto(`${ORIGIN}/settings/profile`);
  await signOut(two);
  await one.waitForURL(`${ORIGIN}/signed-out`);
  await show(other);
  await expect(name(other)).toHaveValue(ADA.displayName);
  await elsewhere.close();
});
