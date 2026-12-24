// A member adds a second passkey and removes the first, with Chromium's virtual authenticators as their two devices.
// The passkeys, the confirmations and the notices are the real API's, on Postgres (apps/api's test-factor-member.ts), so
// what the authenticators sign is verified and the rule for a change decides; the rest of the API is a stand-in.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { json, ORIGIN, problem, WEB } from "../../src/test/built-web.ts";
import { ADA, signIn } from "./members.ts";
import { LEGAL, SIGN_IN_HOST, startSite } from "./site.ts";

/** What the real API answers here; the rest of a member's calls is the stand-in's. */
const REAL = /^\/me\/(?:passkey|confirmation|notifications)/;

async function startMember() {
  const child = spawn("bun", [join(WEB, "../api/src/wiring/test-factor-member.ts"), ORIGIN], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const ended = once(child, "exit");
  const line = await Promise.race([once(child.stdout, "data"), ended.then(() => null)]);
  if (line === null) throw new Error("the API did not start");
  const { url, session } = JSON.parse(String(line[0])) as { url: string; session: string };
  return {
    url,
    session,
    stop: async () => {
      child.stdin.end();
      await ended;
    },
  };
}

test("a second passkey is added once the first confirms it, and the first is removed", async () => {
  const member = await startMember();
  const later = () => new Date(Date.now() + 86_400_000).toISOString();
  /** Each request about passkeys that is not a read, and its answer. */
  const asked: string[] = [];
  const site = await startSite(
    async ({ method, path, search, headers, token, body }) => {
      if (path === "/auth/sign-in/atproto") return json({ url: `https://${SIGN_IN_HOST}/` });
      if (path === "/auth/sign-in/atproto/callback") return json({ sessionToken: member.session, expiresAt: later() });
      if (token !== member.session) return problem(401, "no_session");
      if (REAL.test(path)) {
        const type = headers["content-type"];
        const answer = await fetch(`${member.url}${path}${search}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(type === undefined ? {} : { "content-type": type }) },
          ...(body.length === 0 ? {} : { body: new Uint8Array(body) }),
        });
        const text = await answer.text();
        if (/^\/me\/passkey/.test(path) && method !== "GET") asked.push(`${method} ${path} ${answer.status}`);
        const sent = answer.headers.get("content-type");
        return { status: answer.status, headers: sent === null ? {} : { "content-type": sent }, body: text };
      }
      if (path === "/me/session") return json({ did: ADA.did, expiresAt: later(), email: "confirmed", legal: LEGAL });
      if (path === "/me/profile") return json({ ...ADA, description: "", cid: null });
      return problem(404, "not_found");
    },
    () => `${ORIGIN}/auth/callback?state=x&iss=x&code=x`,
  );
  const browser = await chromium.launch(site.launch);
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    /** A device of the member's; `transport` as only one of them can be the computer's own. */
    const device = async (transport: "internal" | "usb") => {
      const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport,
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      const held = async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
      return { held };
    };
    await signIn(page, ADA);
    await page.goto(`${ORIGIN}/settings/security`);
    const passkeys = page.getByRole("region", { name: "Account passkeys and security keys" });
    const removes = passkeys.getByRole("button", { name: /^Remove / });
    const status = passkeys.getByRole("status");
    const add = passkeys.getByRole("button", { name: "Add a passkey or security key" });

    /** The ids of the member's passkeys, oldest first. */
    const ids = async () => {
      const listed = await fetch(`${member.url}/me/passkeys`, {
        headers: { authorization: `Bearer ${member.session}` },
      });
      const { data } = (await listed.json()) as { data: { id: string; createdAt: string }[] };
      return data.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).map(({ id }) => id);
    };

    // The first way to confirm needs only the sign-in of a moment ago.
    const first = await device("internal");
    await add.click();
    await expect(status).toHaveText("Passkey added.");
    await expect(removes).toHaveCount(1);
    expect(await first.held()).toHaveLength(1);
    expect(asked.splice(0)).toEqual(["POST /me/passkey-registrations 201", "POST /me/passkeys 201"]);

    // The first device confirms, and holds one already, so the new passkey can only be the second's.
    const second = await device("usb");
    await page.reload();
    await add.click();
    await expect(removes).toHaveCount(2);
    await expect(status).toHaveText("Passkey added.");
    expect([(await first.held()).length, (await second.held()).length]).toEqual([1, 1]);

    expect(asked.splice(0)).toEqual([
      "POST /me/passkey-registrations 403",
      "POST /me/passkey-assertions/options 201",
      "POST /me/passkey-assertions 204",
      "POST /me/passkey-registrations 201",
      "POST /me/passkeys 201",
    ]);

    // That confirmation counts for five minutes in this session, so the removal does not ask again.
    const [oldest, newest] = await ids();
    await page.reload();
    await removes.first().click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await expect(status).toHaveText("Passkey removed.");
    await expect(removes).toHaveCount(1);
    expect(asked).toEqual([`DELETE /me/passkeys/${oldest} 204`]);
    expect(await ids()).toEqual([newest]);
  } finally {
    await browser.close();
    await site.stop();
    await member.stop();
  }
});
