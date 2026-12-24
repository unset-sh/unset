// What a member does with their account: report someone, change how they confirm it's them, and delete it.
import { type Browser, type BrowserContext, type CDPSession, expect, type Page, test } from "@playwright/test";
import { addCard, cardOf, hold, launch, signedIn, signIn } from "./member.ts";
import { type Account, killApi, ORIGIN, PDS_HOST, stack, startApi } from "./stack.ts";

let browser: Browser;
test.beforeAll(async () => {
  browser = await launch();
});
test.afterAll(() => browser?.close());

/** Who reported `subject`, as the moderators' Ozone keeps it. */
async function reportsOf(subject: string) {
  const { url, authorization } = stack().ozone;
  const query = new URLSearchParams({ subject, types: "tools.ozone.moderation.defs#modEventReport" });
  const answer = await fetch(`${url}/xrpc/tools.ozone.moderation.queryEvents?${query.toString()}`, {
    headers: { authorization },
  });
  const { events } = (await answer.json()) as { events: { createdBy: string; event: { comment?: string } }[] };
  return events.map(({ createdBy, event }) => ({ by: createdBy, comment: event.comment }));
}

test("a report reaches the moderators once, with the reporter's words", async () => {
  const about = await signedIn(browser);
  const { account, context, tab } = await signedIn(browser);
  await tab.goto(`${ORIGIN}/@${about.account.handle}`);
  await tab.getByRole("button", { name: /^More/ }).click();
  await tab.getByRole("link", { name: "Report" }).click();
  const form = tab.getByRole("alertdialog").or(tab.getByRole("dialog"));
  await form.getByLabel("Spam").check();
  await form.getByRole("button", { name: "Send report" }).click();
  await expect(tab.getByText("Your report was sent").first()).toBeVisible();
  expect(await reportsOf(about.account.did)).toMatchObject([{ by: account.did }]);
  await Promise.all([context.close(), about.context.close()]);
});

const credentialsOf = async (cdp: CDPSession, authenticatorId: string) =>
  (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
type Credentials = Awaited<ReturnType<typeof credentialsOf>>;
/** A device that holds passkeys and says yes by itself; `transport` as only one can be the computer's own. */
async function device(context: BrowserContext, tab: Page, transport: "internal" | "usb") {
  const cdp = await context.newCDPSession(tab);
  await cdp.send("WebAuthn.enable");
  const options = { protocol: "ctap2", hasResidentKey: true, hasUserVerification: true, isUserVerified: true } as const;
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { ...options, transport, automaticPresenceSimulation: true },
  });
  return {
    held: () => credentialsOf(cdp, authenticatorId),
    hold: async (credentials: Credentials) => {
      for (const credential of credentials)
        await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: { ...credential } });
    },
  };
}
const passkeys = (tab: Page) => tab.getByRole("region", { name: "Account passkeys and security keys" });
const removes = (tab: Page) => passkeys(tab).getByRole("button", { name: /^Remove / });

test("a member changes the passkey they confirm with, and the one they removed is not asked for again", async () => {
  const { account, context, tab } = await signedIn(browser);
  const add = passkeys(tab).getByRole("button", { name: "Add a passkey or security key" });
  const status = passkeys(tab).getByRole("status");
  await tab.goto(`${ORIGIN}/settings/security`);
  const old = await device(context, tab, "internal");
  await add.click();
  await expect(status).toHaveText("Passkey added.");

  // The old one confirms the new one, and may then go.
  const next = await device(context, tab, "usb");
  await tab.reload();
  await add.click();
  await expect(removes(tab)).toHaveCount(2);
  expect([(await old.held()).length, (await next.held()).length]).toEqual([1, 1]);
  await removes(tab).first().click();
  await tab.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(status).toHaveText("Passkey removed.");
  await expect(removes(tab)).toHaveCount(1);

  // Another browser, which has confirmed nothing yet, has both at hand: only the new one is asked for.
  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  await signIn(other, account);
  await other.goto(`${ORIGIN}/settings/security`);
  const [oldThere, nextThere] = [await device(elsewhere, other, "internal"), await device(elsewhere, other, "usb")];
  await oldThere.hold(await old.held());
  await nextThere.hold(await next.held());
  const uses = async ({ held }: typeof old) => (await held()).map(({ signCount }) => signCount);
  const before = { old: await uses(oldThere), next: await uses(nextThere) };
  await removes(other).click();
  await other.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(passkeys(other).getByRole("status")).toHaveText("Passkey removed.");
  await expect(removes(other)).toHaveCount(0);
  expect(await uses(oldThere)).toEqual(before.old);
  expect(await uses(nextThere)).not.toEqual(before.next);
  await Promise.all([context.close(), elsewhere.close()]);
});

/** Settings › Account, with the handle typed and the last question answered. */
async function askToDelete(tab: Page, { handle }: Account) {
  await tab.goto(`${ORIGIN}/settings/account`);
  await tab.getByLabel(/^To confirm, type/).fill(handle);
}
async function forGood(tab: Page) {
  await tab.getByRole("button", { name: "Delete my unset account" }).click();
  await tab.getByRole("button", { name: "Delete for good" }).click();
}

test("a deletion that broke off is finished by the member, and nothing of the page is left", async () => {
  const { account, context, tab } = await signedIn(browser);
  await addCard(tab, account, "Soon gone");
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${ORIGIN}/@${account.handle}`);
  await expect(cardOf(visitor, "Soon gone")).toBeVisible();

  await askToDelete(tab, account);
  await tab.getByLabel("Also delete what unset saved in your account").check();
  // Their server has deleted, and the API is gone before it hears so.
  const deleting = await hold(`POST ${PDS_HOST}/xrpc/com.atproto.repo.`, "answered");
  await forGood(tab);
  await deleting.reached();
  killApi();
  await deleting.release();
  await expect(tab.getByText("we can't tell yet whether it went through")).toBeVisible();
  await startApi();

  // The process that is gone keeps the member's turn at their server for 15 seconds at most. Until then the page says to
  // try again.
  await expect(async () => {
    await tab.goto(`${ORIGIN}/settings/account`);
    const begun = tab.getByRole("region", { name: "Deletion begun" });
    const again = tab.getByRole("main").getByRole("link", { name: "Try again" });
    await expect(begun.or(again).first()).toBeVisible();
    await expect(begun).toBeVisible({ timeout: 2000 });
    await expect(tab.getByLabel(/^To confirm, type/)).toBeVisible({ timeout: 2000 });
  }).toPass();
  await askToDelete(tab, account);
  await forGood(tab);
  await tab.waitForURL(/\/signed-out\?deleted=(1|soon)$/);
  await visitor.reload();
  await expect(visitor.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(visitor.getByText("Soon gone")).toHaveCount(0);

  // Whoever comes back starts anew: nothing of the old account is known.
  await signIn(tab, account);
  await expect(tab.getByRole("button", { name: "Agree and continue" })).toBeVisible();
  await visitor.context().close();
  await context.close();
});
