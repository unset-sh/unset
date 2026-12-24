// Settings > Notifications of a member in more communities than one form can carry: one choice is saved, wherever in the
// list it is, with and without scripts.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, type Sender, signIn, startMembers } from "./members.ts";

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

const didOf = (n: number) => `did:plc:${String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26)).padEnd(24, "z")}`;
const sendersOf = (communities: number): Sender[] =>
  [
    { source: "security", locked: true },
    { source: "people" },
    { source: "communities" },
    ...Array.from({ length: communities }, (_, n) => {
      const community = { did: didOf(n), handle: `group-${n}.example.com`, displayName: `Group ${n}` };
      return { source: `community:${community.did}`, community };
    }),
  ].map((sender) => ({ locked: false, show: true, badge: true, ...sender }));

const rowOf = (tab: Page, n: number) => tab.locator(`[id="community-${didOf(n)}"]`);
const boxOf = (tab: Page, n: number) => rowOf(tab, n).getByRole("checkbox", { name: "Show", exact: true });

async function opened(communities: number, javaScriptEnabled: boolean) {
  members.senders = sendersOf(communities);
  members.choices.length = 0;
  const context = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled });
  const tab = await context.newPage();
  await signIn(tab, ADA);
  return { context, tab };
}

for (const javaScriptEnabled of [true, false]) {
  for (const communities of [3, 150, 300]) {
    test(`one of ${communities} communities is hidden, script ${javaScriptEnabled ? "on" : "off"}`, async () => {
      const { context, tab } = await opened(communities, javaScriptEnabled);
      const last = communities - 1;
      for (const n of [0, last]) {
        // As a community's page links to its own row.
        const source = `community:${didOf(n)}`;
        await tab.goto(`${ORIGIN}/settings/notifications?at=${source}#${source.replace(":", "-")}`);
        await expect(rowOf(tab, n)).toBeInViewport();
        await boxOf(tab, n).uncheck();
        await tab.getByRole("button", { name: "Save notification settings" }).click();
        await expect(tab.getByText("Saved.", { exact: true })).toBeVisible();
        await expect(boxOf(tab, n)).not.toBeChecked();
        await expect(boxOf(tab, n === 0 ? 1 : n - 1)).toBeChecked();
        expect(members.choices.at(-1)).toEqual([{ source, show: false }]);
      }
      await context.close();
    });
  }
}

const save = (tab: Page) => tab.getByRole("button", { name: "Save notification settings" }).click();

for (const javaScriptEnabled of [true, false]) {
  test(`each page of senders is saved by itself, script ${javaScriptEnabled ? "on" : "off"}`, async () => {
    const { context, tab } = await opened(150, javaScriptEnabled);
    await tab.goto(`${ORIGIN}/settings/notifications`);
    await expect(tab.getByText("Showing 1 to 100 of 152 senders.")).toBeVisible();
    for (const n of [0, 1]) {
      await boxOf(tab, n).uncheck();
      await save(tab);
      await expect(tab.getByText("Saved.", { exact: true })).toBeVisible();
      await expect.poll(() => members.choices.length).toBe(n + 1);
    }
    // The second save names no more than was changed for it.
    expect(members.choices).toEqual([0, 1].map((n) => [{ source: `community:${didOf(n)}`, show: false }]));

    await tab.getByRole("link", { name: "Next page" }).click();
    await expect(tab.getByText("Showing 101 to 152 of 152 senders.")).toBeVisible();
    await expect(tab.getByText("Saved.", { exact: true })).toBeHidden();
    await expect(rowOf(tab, 0)).toBeHidden();
    await boxOf(tab, 120).uncheck();
    await save(tab);
    await expect(tab.getByText("Saved.", { exact: true })).toBeVisible();
    await expect(tab.getByText("Showing 101 to 152 of 152 senders.")).toBeVisible();
    await expect(boxOf(tab, 120)).not.toBeChecked();
    await expect(boxOf(tab, 121)).toBeChecked();
    expect(members.choices.at(-1)).toEqual([{ source: `community:${didOf(120)}`, show: false }]);

    await tab.getByRole("link", { name: "Previous page" }).click();
    await expect(boxOf(tab, 0)).not.toBeChecked();
    await expect(boxOf(tab, 2)).toBeChecked();
    await context.close();
  });
}

test("another page of senders asks first while this one has a choice that is not saved", async () => {
  const { context, tab } = await opened(150, true);
  await tab.goto(`${ORIGIN}/settings/notifications`);
  await boxOf(tab, 3).uncheck();
  await tab.getByRole("link", { name: "Next page" }).click();
  await tab.getByRole("button", { name: "Keep editing" }).click();
  await expect(boxOf(tab, 3)).not.toBeChecked();
  await save(tab);
  await expect(tab.getByText("Saved.", { exact: true })).toBeVisible();
  await tab.getByRole("link", { name: "Next page" }).click();
  await expect(tab.getByText("Showing 101 to 152 of 152 senders.")).toBeVisible();
  await context.close();
});

test("a save after coming from another page changes no other box", async () => {
  const { context, tab } = await opened(3, true);
  await tab.goto(`${ORIGIN}/settings/profile`);
  await tab.locator('a[href="/settings/notifications"]:visible').first().click();
  for (const n of [0, 1]) {
    await boxOf(tab, n).uncheck();
    await save(tab);
    await expect.poll(() => members.choices.length).toBe(n + 1);
    await expect(tab.getByText("Saved.", { exact: true })).toBeVisible();
    await expect(boxOf(tab, n)).not.toBeChecked();
    await expect(boxOf(tab, 2)).toBeChecked();
  }
  expect(members.choices).toEqual([0, 1].map((n) => [{ source: `community:${didOf(n)}`, show: false }]));
  await context.close();
});
