// A member whose own server ended unset's access: this browser stays signed in, and one press connects them again and
// brings them back to the page they were on.
import { type Browser, chromium, expect, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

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

for (const javaScriptEnabled of [true, false]) {
  test(`a save sent after the grant ended leads to one press and back, script ${javaScriptEnabled ? "on" : "off"}`, async () => {
    members.grantEnded = false;
    const context = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled });
    const tab = await context.newPage();
    const session = async () => (await context.cookies()).find(({ name }) => name === "__Host-sid")?.value;
    await signIn(tab, ADA);
    await tab.goto(`${ORIGIN}/settings/profile`);
    const before = await session();
    expect(before).toBeDefined();

    members.grantEnded = true;
    await tab.getByRole("textbox", { name: "Display name" }).fill("Ada again");
    await tab.getByRole("button", { name: /^Save/ }).click();
    await expect(tab.getByRole("heading", { name: "Reconnect your account" })).toBeVisible();
    expect(await session()).toBe(before);

    await tab.getByRole("button", { name: "Reconnect" }).click();
    await tab.waitForURL(`${ORIGIN}/settings/profile`);
    await expect(tab.getByRole("textbox", { name: "Display name" })).toHaveValue(ADA.displayName);
    expect(await session()).toBe(before);
    await context.close();
  });
}
