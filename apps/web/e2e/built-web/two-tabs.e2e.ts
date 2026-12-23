// One browser, two tabs, two accounts: what a member typed is never saved to the account that signed in after them in
// the other tab, nor shown to it, and can still be sent once they are signed in again. The first tab is one the sign-out
// did not reach; signed-out-tabs.e2e.ts holds what the others do.
import { type Browser, chromium, expect, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, ALERT, BEN, blockedBy, mute, signIn, signOut, startMembers } from "./members.ts";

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

/** Ada types a new name in the first tab; Ben then signs in from the second, and the first tab's form is sent. */
async function refusedSave() {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const [one, two] = [await context.newPage(), await context.newPage()];
  members.saves.length = 0;
  await mute(two);
  await signIn(one, ADA);
  await one.goto(`${ORIGIN}/settings/profile`);
  await one.getByRole("textbox", { name: "Display name" }).fill("Ada, typed before");
  await signOut(two);
  await signIn(two, BEN);
  await one.getByRole("button", { name: /^Save/ }).click();
  await expect(one.getByRole("heading", { name: /signed in to another account/ })).toBeVisible();
  expect(members.saves).toEqual([]);
  return { context, one, two };
}

test("a form left open in one tab is saved only once its own member is signed in again", async () => {
  const { context, one, two } = await refusedSave();
  await signOut(two);
  await signIn(two, ADA);
  // Reloading the refusal sends the same form once more, as its text says.
  await one.reload();
  await expect(one.getByRole("textbox", { name: "Display name" })).toBeVisible();
  expect(members.saves).toMatchObject([{ by: ADA.handle, body: { displayName: "Ada, typed before" } }]);
  await context.close();
});

test("going back after the refusal shows the new member's own form, without the first one's words", async () => {
  const { context, one } = await refusedSave();
  await one.goBack();
  await expect(one.getByRole("textbox", { name: "Display name" })).toHaveValue(BEN.displayName);
  await expect(one.getByText("Ada, typed before")).toHaveCount(0);
  await context.close();
});

test("a window left open shows nothing of the account signed in elsewhere, and opens its lists as that account's", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const [one, two] = [await context.newPage(), await context.newPage()];
  await mute(two);
  await signIn(one, ADA);
  await one.goto(`${ORIGIN}/settings/profile`);
  await signOut(two);
  await signIn(two, BEN);
  members.site.reads.length = 0;
  await one
    .getByRole("link", { name: /^Blocked/ })
    .first()
    .click();
  await expect(one.getByRole("link", { name: blockedBy(BEN) })).toBeVisible();
  await expect(one.locator(`form[action*="${encodeURIComponent(ADA.did)}"]`)).toHaveCount(0);
  const adas = members.site.reads.filter(({ openedFor }) => openedFor === ADA.did);
  expect(adas.map(({ status }) => status)).toContain(409);
  expect(adas.filter(({ status }) => status !== 409)).toEqual([]);
  expect(JSON.stringify(adas)).not.toMatch(new RegExp(`${BEN.did}|${ALERT}|ben\\.example`));
  await context.close();
});
