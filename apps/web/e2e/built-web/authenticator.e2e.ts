// Connecting an authenticator app, from Settings and from Setup: the key to type is the whole secret of the address the
// API gave, and an address without exactly one is unavailable, as any answer that cannot be read is.
import { type Browser, chromium, expect, test } from "@playwright/test";
import { type ApiAnswer, json, ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPABCA";
const GROUPED = "JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP ABCA";
const started = (query: string) =>
  json({ uri: `otpauth://totp/unset:ada.example.com?${query}`, backupCodes: ["aaaaa-bbbbb"] }, 201);
const UNREADABLE: readonly [string, ApiAnswer][] = [
  ["no secret", started("issuer=unset")],
  ["part of a secret", started(`secret=${SECRET}!`)],
  ["two secrets", started(`secret=${SECRET}&secret=${SECRET}`)],
  ["an answer that is not JSON", { status: 201, body: `secret=${SECRET}` }],
];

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

for (const path of ["/settings/security", "/setup/authenticator"]) {
  /** Opens the page and starts an app: Setup does so by itself as it opens. */
  const start = async (answer: ApiAnswer) => {
    members.authenticator = answer;
    const tab = await browser.newPage();
    await signIn(tab, ADA);
    await tab.goto(`${ORIGIN}${path}`);
    if (path === "/settings/security") await tab.getByRole("button", { name: "Connect an authenticator app" }).click();
    return tab;
  };

  test(`${path} shows the whole key, its link and the backup codes`, async () => {
    const tab = await start(started(`secret=${SECRET}&issuer=unset&digits=6&period=30`));
    await expect(tab.getByText(GROUPED, { exact: true })).toBeVisible();
    await expect(tab.getByRole("link", { name: "open it in your app" })).toHaveAttribute(
      "href",
      `otpauth://totp/unset:ada.example.com?secret=${SECRET}&issuer=unset&digits=6&period=30`,
    );
    await expect(tab.getByText("aaaaa-bbbbb")).toBeVisible();
    await tab.close();
  });

  for (const [what, answer] of UNREADABLE) {
    test(`${path} says it is unavailable for ${what}, and shows and logs none of it`, async () => {
      const tab = await start(answer);
      await expect(tab.getByText("This is unavailable right now. Try again soon.")).toBeVisible();
      const shown = await tab.content();
      for (const kept of ["JBSW", "otpauth:", "aaaaa-bbbbb"]) {
        expect(shown).not.toContain(kept);
        expect(members.site.log.text).not.toContain(kept);
      }
      expect(members.site.log.text).toContain("service.unavailable");
      await tab.close();
    });
  }
}
