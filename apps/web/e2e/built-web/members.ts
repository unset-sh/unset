// Two members of the stand-in API and their private lists, and how a tab signs in and out as them.
import type { Page } from "@playwright/test";
import { json, ORIGIN, problem } from "../../src/test/built-web.ts";
import { LEGAL, SIGN_IN_HOST, startSite } from "./site.ts";

export const ADA = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example.com", displayName: "Ada" };
export const BEN = { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "ben.example.com", displayName: "Ben" };
const CID = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";

export const ALERT = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";
export const blockedBy = ({ handle }: typeof ADA) => `blocked-by-${handle}`;

/** The site with both members, what they saved, and whether the API refuses to end a session or has lost its grants. */
export async function startMembers() {
  const members = new Map<string, typeof ADA>();
  const saves: { readonly by: string; readonly body: unknown }[] = [];
  const state = { failSignOut: false, grantEnded: false, setupDone: false };
  /** The session that asked to reconnect, by the nonce it did so with. */
  const reconnecting = new Map<string, string>();
  let signIns = 0;
  const later = () => new Date(Date.now() + 86_400_000).toISOString();
  const site = await startSite(
    ({ method, path, token, body }) => {
      const sent = () => JSON.parse(body.toString("utf8")) as Record<string, string>;
      if (path === "/auth/sign-in/atproto") {
        return json({ url: `https://${SIGN_IN_HOST}/?as=${sent()["identifier"] ?? sent()["handle"] ?? ""}` });
      }
      if (path === "/auth/sign-in/atproto/end") return { status: 204 };
      if (path === "/auth/sign-in/atproto/callback") {
        const asker = reconnecting.get(sent()["nonce"] ?? "");
        if (asker !== undefined) {
          if (asker !== token) return problem(400, "expired");
          state.grantEnded = false;
          return json({ sessionToken: asker, expiresAt: later() });
        }
        const member = new URLSearchParams(sent()["query"]).get("code") === BEN.handle ? BEN : ADA;
        const sessionToken = `${`s${(signIns += 1)}`.padEnd(32, "x")}.${"s".repeat(43)}=`;
        members.set(sessionToken, member);
        return json({ sessionToken, expiresAt: later() });
      }
      const member = members.get(token ?? "");
      if (member === undefined) return problem(401, "no_session");
      if (path === "/auth/sign-out") {
        if (state.failSignOut) return problem(503, "unavailable");
        members.delete(token ?? "");
        return { status: 204 };
      }
      if (path === "/me/session") {
        return json({ did: member.did, expiresAt: later(), email: "confirmed", legal: LEGAL });
      }
      if (path === "/me/reconnect") {
        reconnecting.set(sent()["nonce"] ?? "", token ?? "");
        return json({ url: `https://${SIGN_IN_HOST}/?as=${member.handle}` });
      }
      if (path === "/me/profile") {
        if (state.grantEnded) return problem(401, "session_ended");
        if (method !== "GET") saves.push({ by: member.handle, body: sent() });
        return json({ ...member, description: "", cid: CID });
      }
      // Known only once a test says so: until then a sign-in lands on the setup roadmap.
      if (path === "/me/confirmation-methods" && state.setupDone) {
        return json({ passkeys: 1, authenticator: false, backupCodes: 0, email: null });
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
  return Object.assign(state, { site, saves, endSessions: () => members.clear() });
}

export async function signIn(tab: Page, { handle }: typeof ADA) {
  await tab.goto(`${ORIGIN}/login`);
  await tab.getByRole("textbox").first().fill(handle);
  await tab.getByRole("button", { name: "Sign in", exact: true }).click();
  await tab.waitForURL((url) => url.origin === ORIGIN && !url.pathname.startsWith("/login"));
}
export const signOutButton = (tab: Page) =>
  tab
    .getByRole("main")
    .getByRole("button", { name: /^Sign out/ })
    .first();
export async function signOut(tab: Page) {
  await tab.goto(`${ORIGIN}/settings/account`);
  await signOutButton(tab).click();
  await tab.waitForURL(`${ORIGIN}/signed-out`);
}

/** A tab that tells the others nothing, as one opened before tabs told each other. */
export const mute = (tab: Page) =>
  tab.addInitScript(() => {
    BroadcastChannel.prototype.postMessage = () => undefined;
  });
/** The browser shows the tab again. */
export const show = (tab: Page) => tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
