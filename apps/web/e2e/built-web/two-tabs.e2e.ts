// One browser, two tabs, two accounts: what a member typed is never saved to the account that signed in after them in
// the other tab, nor shown to it, and can still be sent once they are signed in again.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { json, ORIGIN, problem } from "../../src/test/built-web.ts";
import { LEGAL, SIGN_IN_HOST, startSite } from "./site.ts";

const ADA = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example.com", displayName: "Ada" };
const BEN = { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "ben.example.com", displayName: "Ben" };
const CID = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";

const ALERT = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";
const blockedBy = ({ handle }: typeof ADA) => `blocked-by-${handle}`;

const members = new Map<string, typeof ADA>();
const saves: { readonly by: string; readonly body: unknown }[] = [];
let site: Awaited<ReturnType<typeof startSite>>;
let browser: Browser;

test.beforeAll(async () => {
  const later = () => new Date(Date.now() + 86_400_000).toISOString();
  site = await startSite(
    ({ method, path, token, body }) => {
      const sent = () => JSON.parse(body.toString("utf8")) as Record<string, string>;
      if (path === "/auth/sign-in/atproto") {
        return json({ url: `https://${SIGN_IN_HOST}/?as=${sent()["identifier"] ?? sent()["handle"] ?? ""}` });
      }
      if (path === "/auth/sign-in/atproto/callback") {
        const member = new URLSearchParams(sent()["query"]).get("code") === BEN.handle ? BEN : ADA;
        const sessionToken = `${`s${members.size}`.padEnd(32, "x")}.${"s".repeat(43)}=`;
        members.set(sessionToken, member);
        return json({ sessionToken, expiresAt: later() });
      }
      const member = members.get(token ?? "");
      if (member === undefined) return problem(401, "no_session");
      if (path === "/auth/sign-out") {
        members.delete(token ?? "");
        return { status: 204 };
      }
      if (path === "/me/session") {
        return json({ did: member.did, expiresAt: later(), email: "confirmed", legal: LEGAL });
      }
      if (path === "/me/profile") {
        if (method !== "GET") saves.push({ by: member.handle, body: sent() });
        return json({ ...member, description: "", cid: CID });
      }
      // What only this member may see: whom they blocked, and an alert.
      if (path === "/me/hidden") {
        const did = `did:plc:${(member === BEN ? "d" : "c").repeat(24)}`;
        return json({ blocked: [{ did, handle: blockedBy(member), displayName: blockedBy(member) }], muted: [] });
      }
      if (path === "/me/notifications") {
        const entry = { id: ALERT, reason: "sign_in", topic: null, text: null, plugin: null, place: null };
        return json({
          data: member === BEN ? [{ ...entry, sentAt: later(), seen: false }] : [],
          count: member === BEN ? 1 : 0,
        });
      }
      return problem(404, "not_found");
    },
    (asked) => `${ORIGIN}/auth/callback?state=x&iss=x&code=${asked.searchParams.get("as")}`,
  );
  browser = await chromium.launch(site.launch);
});
test.afterAll(async () => {
  await browser?.close();
  await site?.stop();
});

async function signIn(tab: Page, { handle }: typeof ADA) {
  await tab.goto(`${ORIGIN}/login`);
  await tab.getByRole("textbox").first().fill(handle);
  await tab.getByRole("button", { name: "Sign in", exact: true }).click();
  await tab.waitForURL((url) => url.origin === ORIGIN && !url.pathname.startsWith("/login"));
}
async function signOut(tab: Page) {
  await tab.goto(`${ORIGIN}/settings/account`);
  await tab
    .getByRole("main")
    .getByRole("button", { name: /^Sign out/ })
    .first()
    .click();
  await tab.waitForURL(`${ORIGIN}/signed-out`);
}

/** Ada types a new name in the first tab; Ben then signs in from the second, and the first tab's form is sent. */
async function refusedSave() {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const [one, two] = [await context.newPage(), await context.newPage()];
  saves.length = 0;
  await signIn(one, ADA);
  await one.goto(`${ORIGIN}/settings/profile`);
  await one.getByRole("textbox", { name: "Display name" }).fill("Ada, typed before");
  await signOut(two);
  await signIn(two, BEN);
  await one.getByRole("button", { name: /^Save/ }).click();
  await expect(one.getByRole("heading", { name: /signed in to another account/ })).toBeVisible();
  expect(saves).toEqual([]);
  return { context, one, two };
}

test("a form left open in one tab is saved only once its own member is signed in again", async () => {
  const { context, one, two } = await refusedSave();
  await signOut(two);
  await signIn(two, ADA);
  // Reloading the refusal sends the same form once more, as its text says.
  await one.reload();
  await expect(one.getByRole("textbox", { name: "Display name" })).toBeVisible();
  expect(saves).toMatchObject([{ by: ADA.handle, body: { displayName: "Ada, typed before" } }]);
  await context.close();
});

test("going back after the refusal shows the new member's own form, without the first one's words", async () => {
  const { context, one } = await refusedSave();
  await one.goBack();
  await expect(one.getByRole("textbox", { name: "Display name" })).toHaveValue(BEN.displayName);
  await expect(one.getByText("Ada, typed before")).toHaveCount(0);
  await context.close();
});

test("a window left open shows nothing of the account signed in elsewhere, and works again for its own", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const [one, two] = [await context.newPage(), await context.newPage()];
  saves.length = 0;
  site.reads.length = 0;
  const adas = () => site.reads.filter(({ openedFor }) => openedFor === ADA.did);
  const NOTICE = one.getByRole("alert").filter({ hasText: "signed in to another account" });
  const name = one.getByRole("textbox", { name: "Display name" });
  /** Coming back to the tab after a while, which reads the notifications again. */
  const comeBack = async () => {
    await one.clock.fastForward("02:00");
    const read = one.waitForResponse((answer) => answer.url().includes("__data.json"));
    await one.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await read;
  };
  await one.clock.install();
  await signIn(one, ADA);
  await one.goto(`${ORIGIN}/settings/profile`);
  await name.fill("Ada, typed before");

  await signOut(two);
  await signIn(two, BEN);
  await comeBack();
  await expect(NOTICE).toBeVisible();
  await expect(name).toHaveValue("Ada, typed before");
  await expect(one.getByRole("button", { name: /^Notifications/ }).first()).not.toHaveAccessibleName(/1/);

  await signOut(two);
  await signIn(two, ADA);
  await comeBack();
  await expect(NOTICE).toHaveCount(0);
  await expect(name).toHaveValue("Ada, typed before");
  expect(adas().map(({ status }) => status)).toEqual(expect.arrayContaining([200, 409]));
  expect(JSON.stringify(adas())).not.toMatch(new RegExp(`${BEN.did}|${ALERT}|ben\\.example`));
  await one.getByRole("button", { name: /^Save/ }).click();
  await expect.poll(() => saves).toMatchObject([{ by: ADA.handle, body: { displayName: "Ada, typed before" } }]);

  // A list the window is taken to while Ben is signed in opens as Ben's own page, with forms that name him.
  await one.goto(`${ORIGIN}/settings/profile`);
  await signOut(two);
  await signIn(two, BEN);
  site.reads.length = 0;
  await one
    .getByRole("link", { name: /^Blocked/ })
    .first()
    .click();
  await expect(one.getByRole("link", { name: blockedBy(BEN) })).toBeVisible();
  await expect(one.locator(`form[action*="${encodeURIComponent(ADA.did)}"]`)).toHaveCount(0);
  expect(adas().filter(({ status }) => status !== 409)).toEqual([]);
  await context.close();
});
