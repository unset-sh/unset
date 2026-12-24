// A plugin's options in a script that takes three bytes a sign, saved with and without scripts, and what a member sees
// when they are more than one form can carry.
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
  const script = javaScriptEnabled ? "on" : "off";
  /** Fills `count` texts to their `maxLength` and presses Save. */
  const sent = async (count: number, maxLength: number) => {
    members.plugin.settings = Array.from({ length: count }, (_, n) => ({
      key: `text${n}`,
      label: `Text ${n}`,
      kind: "text",
      maxLength,
    }));
    members.plugin.values = {};
    const context = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled });
    const tab = await context.newPage();
    await signIn(tab, ADA);
    await tab.goto(`${ORIGIN}/plugins/hello`);
    for (let n = 0; n < count; n += 1)
      await tab.getByRole("textbox", { name: `Text ${n}`, exact: true }).fill("界".repeat(maxLength));
    await tab.getByRole("button", { name: "Save options" }).click();
    return { context, tab };
  };

  // A plugin has sixteen at most, and a text that names no length of its own takes 200.
  for (const count of [10, 16]) {
    test(`${count} texts of 200 signs outside ASCII are saved, script ${script}`, async () => {
      const { context, tab } = await sent(count, 200);
      await expect(tab.getByText("Options saved.")).toBeVisible();
      expect(Object.values(members.plugin.values)).toEqual(Array(count).fill("界".repeat(200)));
      await context.close();
    });
  }

  test(`more than the form can carry is refused as too large, and nothing is saved, script ${script}`, async () => {
    const { context, tab } = await sent(16, 500);
    await expect(tab.getByText("That is too large to send.")).toBeVisible();
    await expect(tab.getByText("Options saved.")).toBeHidden();
    expect(members.plugin.values).toEqual({});
    await context.close();
  });
}
