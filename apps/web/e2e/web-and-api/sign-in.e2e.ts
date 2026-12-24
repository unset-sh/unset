import { type Browser, expect, test } from "@playwright/test";
import { launch, signedIn } from "./member.ts";
import { ORIGIN } from "./stack.ts";

let browser: Browser;
test.beforeAll(async () => {
  browser = await launch();
});
test.afterAll(() => browser?.close());

test("a new member signs in at their own server and reaches their first page", async () => {
  const { account, context, tab } = await signedIn(browser);
  await tab.goto(`${ORIGIN}/@${account.handle}`);
  await expect(tab.getByText(`@${account.handle}`).first()).toBeVisible();
  await context.close();
});
