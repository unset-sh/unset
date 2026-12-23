// After the chat suite's first three tests, on the old release: the move, then the way back. Each time member A signs in
// again and reads the messages from before, with the chat passkey A made then.
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { a, b, addWebPasskey, box, openBox, readyBox, seeInHistory, signIn, WEB } from "../chat.e2e.ts";

const HOUR = 3_600_000;
/** The pages wait elsewhere: calls they make while the stack is away are no fault of the chat's. */
async function run(stage: "move" | "back") {
  for (const { page } of [a, b]) await page.goto("about:blank");
  execFileSync(
    new URL("../../../../deploy/environments/staging/rehearsal/product.sh", import.meta.url).pathname,
    [stage],
    { stdio: "inherit", timeout: HOUR },
  );
}

/** Signs A in with a password again: unset.sh has forgotten A, and the PDS's own sign-in is cleared. */
async function returns() {
  await a.context.clearCookies({ domain: "pds.local.unset.sh" });
  await signIn(a);
}

async function readsHistory() {
  await a.page.goto(`${WEB}/home`);
  await openBox(a.page);
  await readyBox(a.page);
  await box(a.page).getByRole("listitem").getByRole("button").first().click();
  await seeInHistory(box(a.page), "Hello A, request accepted.");
}

test("move: the reset and the new release sign everybody out and keep the chat", async () => {
  test.setTimeout(HOUR);
  await run("move");
  await a.page.goto(`${WEB}/settings/security`);
  await expect(a.page).toHaveURL(/\/login/);
  await returns();
  await addWebPasskey(a);
  await readsHistory();
});

test("move: going back brings the old release and its data", async () => {
  test.setTimeout(HOUR);
  await run("back");
  await a.context.clearCookies({ domain: "local.unset.sh" });
  await returns();
  await readsHistory();
});
