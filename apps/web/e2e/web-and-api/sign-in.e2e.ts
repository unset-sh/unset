// One browser, one account: who is signed in, on the page and at the API, is the same in every tab whatever order the
// answers come in.
import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { approve, arrived, hold, join, launch, newMember, signIn, toOwnServer } from "./member.ts";
import { type Account, ORIGIN } from "./stack.ts";

let browser: Browser;
let context: BrowserContext;
test.beforeAll(async () => {
  browser = await launch();
});
test.afterAll(() => browser?.close());
test.beforeEach(async () => {
  context = await browser.newContext();
});
test.afterEach(() => context.close());

/** The API says to this tab, on a page it reads anew, that `account` is signed in. */
async function isSignedIn(tab: Page, account: Account) {
  await tab.goto(`${ORIGIN}/settings/account`);
  await expect(tab.getByRole("main").getByText(account.did, { exact: true })).toBeVisible();
}
const refused = (tab: Page) => tab.getByRole("heading", { name: "You are already signed in" });

test("a new member signs in at their own server and reaches their first page", async () => {
  const account = await newMember();
  const tab = await context.newPage();
  await join(tab, account);
  await tab.goto(`${ORIGIN}/@${account.handle}`);
  await expect(tab.getByText(`@${account.handle}`).first()).toBeVisible();
  await isSignedIn(tab, account);
});

test("a second account's sign-in is refused, and the first stays signed in", async () => {
  const [first, second] = [await newMember(), await newMember()];
  const [one, two] = [await context.newPage(), await context.newPage()];
  await toOwnServer(two, second);
  await join(one, first);
  await approve(two, second);
  await expect(refused(two)).toBeVisible();
  await expect(two.getByText(`This browser is signed in as @${first.handle}.`)).toBeVisible();
  for (const tab of [one, two]) await isSignedIn(tab, first);
});

test("of two sign-ins whose answers come late, one is signed in and the other is told", async () => {
  const [first, second] = [await newMember(), await newMember()];
  const [one, two] = [await context.newPage(), await context.newPage()];
  await toOwnServer(one, first);
  await toOwnServer(two, second);
  // Both have been answered before the browser hears of either, and it hears of the later one first.
  const early = await hold("GET unset.e2e/auth/callback", "answered");
  await approve(one, first);
  await early.reached();
  const late = await hold("GET unset.e2e/auth/callback", "answered");
  await approve(two, second);
  await late.reached();
  await late.release();
  await arrived(two);
  await early.release();
  await expect(refused(one)).toBeVisible();
  await expect(one.getByText(`This browser is signed in as @${second.handle}.`)).toBeVisible();
  await two.getByRole("button", { name: "Agree and continue" }).click();
  for (const tab of [one, two]) await isSignedIn(tab, second);
});

test("signing out in one tab ends the other, and another browser stays signed in", async () => {
  const account = await newMember();
  const [one, two] = [await context.newPage(), await context.newPage()];
  await join(one, account);
  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  await signIn(other, account);
  await isSignedIn(one, account);
  await isSignedIn(two, account);
  await one.getByRole("main").getByRole("button", { name: "Sign out" }).click();
  for (const tab of [one, two]) {
    await tab.waitForURL(`${ORIGIN}/signed-out`);
    await expect(tab.getByText(account.did)).toHaveCount(0);
  }
  await two.goto(`${ORIGIN}/settings/account`);
  await expect(two).toHaveURL(/\/login/);
  await isSignedIn(other, account);
  await elsewhere.close();
});
