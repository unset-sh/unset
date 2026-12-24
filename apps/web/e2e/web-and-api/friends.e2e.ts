// A friendship between two members, each in a browser of their own, and what it lets them see.
import { type Browser, expect, type Page, test } from "@playwright/test";
import { addCard, cardOf, hold, launch, showCardTo, signedIn } from "./member.ts";
import { type Account, ORIGIN } from "./stack.ts";

let browser: Browser;
test.beforeAll(async () => {
  browser = await launch();
});
test.afterAll(() => browser?.close());

const pageOf = ({ handle }: Account) => `${ORIGIN}/@${handle}`;
const ask = (tab: Page) => tab.getByRole("button", { name: /^Add .* as a friend$/ });
const friends = (tab: Page) => tab.getByRole("button", { name: /^Friends with / });
const requestOf = ({ did }: Account) => `${ORIGIN}/notifications?r=${encodeURIComponent(`friend:${did}`)}`;
async function accept(tab: Page, from: Account) {
  await tab.goto(requestOf(from));
  const yes = tab.getByRole("button", { name: "Accept request" });
  await yes.click();
  await expect(yes).toHaveCount(0);
}
/** The page of `other`, read anew until it shows this: what one member did reaches the other a moment later. */
async function shows(tab: Page, other: Account, seen: () => Promise<void>) {
  await expect(async () => {
    await tab.goto(pageOf(other));
    await seen();
  }).toPass();
}

test("a friend sees a card for friends from the yes until the friendship ends", async () => {
  const [ada, ben] = [await signedIn(browser), await signedIn(browser)];
  const words = "For my friends";
  await addCard(ada.tab, ada.account, words);
  await showCardTo(ada.tab, words, "Friends");
  await ben.tab.goto(pageOf(ada.account));
  await expect(ask(ben.tab)).toBeVisible();
  await expect(ben.tab.getByText(words)).toHaveCount(0);

  await ask(ben.tab).click();
  await expect(ben.tab.getByRole("button", { name: /^Friend request sent/ })).toBeVisible();
  await expect(ben.tab.getByText(words)).toHaveCount(0);
  await accept(ada.tab, ben.account);
  await shows(ben.tab, ada.account, async () => {
    await expect(friends(ben.tab)).toBeVisible({ timeout: 2000 });
    await expect(cardOf(ben.tab, words)).toBeVisible({ timeout: 2000 });
  });

  await ada.tab.goto(pageOf(ben.account));
  await friends(ada.tab).click();
  await ada.tab.getByRole("alertdialog").getByRole("button", { name: "End friendship" }).click();
  await expect(ask(ada.tab)).toBeVisible();
  // Not a moment later: whoever ends it is told so only once the other can no longer see.
  await ben.tab.goto(pageOf(ada.account));
  await expect(ask(ben.tab)).toBeVisible();
  await expect(ben.tab.getByText(words)).toHaveCount(0);
  await Promise.all([ada.context.close(), ben.context.close()]);
});

test("two members who ask each other at the same moment are friends by one yes, and no request is left", async () => {
  const [ada, ben] = [await signedIn(browser), await signedIn(browser)];
  const asks = [
    { from: ada, to: ben },
    { from: ben, to: ada },
  ];
  const held = await Promise.all(
    asks.map(async ({ from, to }) => {
      await from.tab.goto(pageOf(to.account));
      const sent = await hold(`POST ${new URL(ORIGIN).host}/@${to.account.handle}`, "before");
      await ask(from.tab).click();
      await sent.reached();
      return sent;
    }),
  );
  await Promise.all(held.map((each) => each.release()));
  for (const { from } of asks)
    await expect(from.tab.getByRole("button", { name: /^Friend request sent/ })).toBeVisible();
  await accept(ada.tab, ben.account);
  for (const { from, to } of asks) {
    await shows(from.tab, to.account, () => expect(friends(from.tab)).toBeVisible({ timeout: 2000 }));
    await from.tab.goto(requestOf(to.account));
    await expect(from.tab.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(from.tab.getByRole("button", { name: "Accept request" })).toHaveCount(0);
  }
  await Promise.all([ada.context.close(), ben.context.close()]);
});
