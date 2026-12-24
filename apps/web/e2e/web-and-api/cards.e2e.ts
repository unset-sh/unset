// Who sees a card, asked as a visitor would: on the member's page, in another browser.
import { type Browser, expect, test } from "@playwright/test";
import { addCard, cardOf, launch, showCardTo, signedIn } from "./member.ts";
import { ORIGIN } from "./stack.ts";

let browser: Browser;
test.beforeAll(async () => {
  browser = await launch();
});
test.afterAll(() => browser?.close());

test("a visitor sees a card until its member keeps it to themselves", async () => {
  const { account, context, tab } = await signedIn(browser);
  await addCard(tab, account, "Seen by all");
  await addCard(tab, account, "Mine alone");
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${ORIGIN}/@${account.handle}`);
  await expect(cardOf(visitor, "Seen by all")).toBeVisible();
  await expect(cardOf(visitor, "Mine alone")).toBeVisible();

  await showCardTo(tab, "Mine alone", "Only me");
  await visitor.reload();
  await expect(cardOf(visitor, "Seen by all")).toBeVisible();
  await expect(visitor.getByText("Mine alone")).toHaveCount(0);
  await tab.reload();
  await expect(cardOf(tab, "Mine alone")).toBeVisible();
  await visitor.context().close();
  await context.close();
});
