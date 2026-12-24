// What a member does in more than one journey, and the browser they do it in.
import { randomUUID } from "node:crypto";
import { type Browser, type BrowserContext, chromium, expect, type Page } from "@playwright/test";
import { type Account, type Hold, ORIGIN, PDS_HOST, stack } from "./stack.ts";

/** An account no other journey uses: what one leaves behind is never where another starts. */
let given = 0;
export function newMember(): Account {
  const account = stack().accounts[given++];
  if (account === undefined) throw new Error("no account left: name more in stack.ts");
  return account;
}

export const launch = (): Promise<Browser> => chromium.launch({ args: [...stack().launch] });

/** Holds the next such call. `reached` is once it waits; it goes on with `release`. */
export async function hold(call: string, when: Hold["when"]) {
  const id = randomUUID();
  const ask = async (what: string, body?: Hold) => {
    const init = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) };
    const { ok } = await fetch(`${stack().control}/${what}/${id}`, init);
    if (!ok) throw new Error(`${what}: no such hold`);
  };
  await ask("hold", { call, when });
  return { reached: () => ask("reached"), release: () => ask("release") };
}

/** From unset's sign-in page to the member's own server, where they type their password. */
export async function toOwnServer(tab: Page, { handle }: Account) {
  await tab.goto(`${ORIGIN}/login`);
  await tab.getByRole("textbox", { name: "Handle" }).fill(handle);
  await tab.getByRole("button", { name: "Sign in", exact: true }).click();
  await tab.waitForURL((url) => url.hostname === PDS_HOST);
}

/** The password and the permission, at the member's own server, which then sends the browser back. */
export async function approve(tab: Page, { password }: Account) {
  await tab.locator("input[type=password]").fill(password);
  await tab.getByRole("button", { name: /sign in/i }).click();
  await tab.getByRole("button", { name: /authorize|accept|allow/i }).click();
}

export const arrived = (tab: Page) =>
  tab.waitForURL((url) => url.origin === ORIGIN && !/^\/(login|auth)/.test(url.pathname));

export async function signIn(tab: Page, account: Account) {
  await toOwnServer(tab, account);
  await approve(tab, account);
  await arrived(tab);
}

/** Signs in for the first time and agrees to the terms. */
export async function join(tab: Page, account: Account) {
  await signIn(tab, account);
  await tab.getByRole("button", { name: "Agree and continue" }).click();
  await expect(tab.getByRole("button", { name: "Agree and continue" })).toBeHidden();
}

/** A browser of their own, with the member signed in. */
export async function signedIn(browser: Browser, account = newMember()) {
  const context: BrowserContext = await browser.newContext();
  const tab = await context.newPage();
  await join(tab, account);
  return { account, context, tab };
}
