// After the chat suite's first two tests, on the old release: two members talk, then the move, then the way back. Each
// time they sign in again and read the messages from before with the chat passkeys they made then. What happened after
// the backup must be gone after going back: a message, and a third member's account, which they deleted.
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  a,
  addWebPasskey,
  b,
  box,
  c,
  follow,
  openBox,
  openBrowser,
  openChatWith,
  readyBox,
  seeInHistory,
  signIn,
  WEB,
} from "../chat.e2e.ts";

const HOUR = 3_600_000;
type Member = typeof a;
/** The pages wait elsewhere: calls they make while the stack is away are no fault of the chat's. */
async function run(stage: "move" | "back") {
  for (const { page } of [a, b, c]) await page.goto("about:blank");
  execFileSync(
    new URL("../../../../deploy/environments/staging/rehearsal/product.sh", import.meta.url).pathname,
    [stage],
    { stdio: "inherit", timeout: HOUR },
  );
}

/** Signs in with a password again: unset.sh has forgotten the member, and the PDS's own sign-in is cleared. */
async function returns(member: Member) {
  await member.context.clearCookies({ domain: "local.unset.sh" });
  await member.context.clearCookies({ domain: "pds.local.unset.sh" });
  await signIn(member);
}

const messages = ({ page }: Member) => box(page).getByRole("list", { name: "Messages" });
/** Opens the one conversation the member has. */
async function opensConversation(member: Member) {
  await member.page.goto(`${WEB}/home`);
  await openBox(member.page);
  await readyBox(member.page);
  await box(member.page).getByRole("listitem").getByRole("button").first().click();
  await seeInHistory(box(member.page), "Before the move.");
}
async function sends(member: Member, text: string) {
  await box(member.page).getByLabel("Message", { exact: true }).fill(text);
  await box(member.page).getByRole("button", { name: "Send" }).click();
  await expect(messages(member)).toContainText(text);
}

test("move: on the old release A and B talk, and C joins", async ({ browser }) => {
  await follow(b, a);
  await a.page.goto(`${WEB}/@${b.handle}`);
  await openChatWith(a);
  await box(a.page).getByLabel("Say what it's about (optional)").fill("Hi B.");
  await box(a.page).getByRole("button", { name: "Send a request" }).click();
  await b.page.goto(`${WEB}/home`);
  await openBox(b.page);
  await box(b.page)
    .getByRole("button", { name: /wants to message you/i })
    .click();
  await box(b.page).getByRole("button", { name: "Accept" }).click();
  await sends(b, "Before the move.");
  await expect(messages(a)).toContainText("Before the move.");
  await openBrowser(browser, c);
  await signIn(c);
});

test("move: the reset and the new release sign everybody out and keep the chat", async () => {
  test.setTimeout(HOUR);
  await run("move");
  await a.page.goto(`${WEB}/settings/security`);
  await expect(a.page).toHaveURL(/\/login/);
  for (const member of [a, b]) {
    await returns(member);
    await addWebPasskey(member);
    await opensConversation(member);
  }
  await sends(a, "After the backup.");
  await expect(messages(b)).toContainText("After the backup.");
});

test("move: C deletes their account after the backup", async () => {
  await returns(c);
  await c.page.goto(`${WEB}/settings/account`);
  const handle = c.page.getByLabel(/^To confirm, type/);
  await handle.fill(c.handle);
  await c.page.getByRole("button", { name: "Delete my unset account" }).click();
  // The page asks once more. C has no passkey or code to confirm with, so nothing else comes in between.
  await c.page.getByRole("button", { name: "Delete for good" }).click();
  await c.page.waitForURL(/\/signed-out\?deleted=/);
});

test("move: going back brings the old release and its data, and C stays deleted", async () => {
  test.setTimeout(HOUR);
  // Its last step passes only when C is deleted again.
  await run("back");
  for (const member of [a, b]) {
    await returns(member);
    await opensConversation(member);
    await expect(messages(member)).not.toContainText("After the backup.");
  }
  await sends(b, "After going back.");
  await expect(messages(a)).toContainText("After going back.");
});
