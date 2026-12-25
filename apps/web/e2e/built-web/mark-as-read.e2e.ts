// "Mark all as read" leaves the page once it is pressed. The focus goes to the answer: on the button beside it, it would
// open a tooltip nobody asked for.
import { type Browser, chromium, expect, test } from "@playwright/test";
import { json, ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
/** Whether the member's one notification is read, and how many presses leave it unread, as when it came too late. */
let seen = false;
let tooLate = 0;
test.beforeAll(async () => {
  members = await startMembers();
  members.setupDone = true;
  members.also = ({ method, path }) => {
    if (method === "POST" && path === "/me/notifications/seen") {
      seen = tooLate === 0;
      tooLate -= seen ? 0 : 1;
      return json({ seen: seen ? 1 : 0 });
    }
    if (path !== "/me/notifications") return undefined;
    const id = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5001";
    const entry = { id, reason: "sign_in", topic: "Firefox on macOS", text: null, plugin: null, place: null };
    return json({ data: [{ ...entry, sentAt: "2026-12-07T10:00:00.000Z", seen }], count: seen ? 0 : 1 });
  };
  browser = await chromium.launch(members.site.launch);
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

for (const by of ["the mouse", "the keyboard"]) {
  test(`after marking all as read with ${by} the focus is on the answer, and no tooltip opens`, async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await signIn(tab, ADA);
    const mark = tab.getByRole("button", { name: "Mark all as read" });
    const press = () => (by === "the mouse" ? mark.click() : mark.press("Enter"));
    seen = false;
    tooLate = 1;
    await tab.goto(`${ORIGIN}/notifications`);
    // The shortcut is written by the page's scripts, so they run.
    await expect(tab.getByText(/^(⌘|Ctrl)$/).first()).toBeVisible();
    await press();
    await expect(tab.getByText("Some notifications are still unread.")).toBeFocused();
    // The answer is there already when the button goes.
    await press();
    await expect(mark).toBeHidden();
    await expect(tab.getByText("Everything is marked as read.")).toBeFocused();
    // Longer than a tooltip waits before it opens.
    await tab.waitForTimeout(1000);
    await expect(tab.locator("[data-slot='tooltip-content']")).toHaveCount(0);
    await context.close();
  });
}
