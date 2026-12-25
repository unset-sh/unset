// Two members of the stand-in API and their private lists, and how a tab signs in and out as them.
import type { Page } from "@playwright/test";
import type { Setting } from "@unset-sh/plugin-contract";
import type { OwnedCard } from "../../src/lib/card-board/cards.ts";
import { type Api, type ApiAnswer, json, ORIGIN, problem } from "../../src/test/built-web.ts";
import { LEGAL, SIGN_IN_HOST, startSite } from "./site.ts";

export const ADA = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example.com", displayName: "Ada" };
export const BEN = { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "ben.example.com", displayName: "Ben" };
const CID = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";

/** The name of Hello's page here: never its hash, since each test serves its own. */
const PLUGIN_UI = "a".repeat(64);
export const ALERT = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";
export const blockedBy = ({ handle }: typeof ADA) => `blocked-by-${handle}`;

export type Sender = { readonly source: string; readonly show: boolean; readonly badge: boolean };

/** The site with both members, what they saved, and whether the API refuses to end a session or has lost its grants. */
export async function startMembers() {
  const members = new Map<string, typeof ADA>();
  const saves: { readonly by: string; readonly body: unknown }[] = [];
  const state = {
    failSignOut: false,
    grantEnded: false,
    setupDone: false,
    /** What the API answers a member who starts an authenticator app. */
    authenticator: json({}),
    plugin: { html: "", served: 0, runs: 0, settings: [] as Setting[], values: {} as Record<string, unknown> },
    /** The members' preferences, or null while they cannot be read. */
    preferences: null as Record<string, unknown> | null,
    /** What each member's page holds; the page itself is public. */
    cards: [] as OwnedCard[],
    /** Whose notifications a member can choose about, and every list of changes that was sent. */
    senders: [] as Sender[],
    choices: [] as unknown[],
    /** What a test answers itself, before anything here; undefined leaves the call to the rest. */
    also: undefined as ((call: Parameters<Api>[0]) => ApiAnswer | undefined) | undefined,
  };
  /** The session that asked to reconnect, by the nonce it did so with. */
  const reconnecting = new Map<string, string>();
  let signIns = 0;
  const later = () => new Date(Date.now() + 86_400_000).toISOString();
  const site = await startSite(
    (call) => {
      const own = state.also?.(call);
      if (own !== undefined) return own;
      const { method, path, token, body } = call;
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
      // The page of Ben as anyone reads it.
      if (/^\/users\/[^/]+\/profile$/.test(path)) {
        const style = { accent: "default", typography: "default" };
        return json({ ...BEN, visibility: "public", style, cards: state.cards, search: { indexable: false } });
      }
      if (path === "/communities/handle-domain") return json({ domain: "groups.example.com" });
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
      if (path === "/me/notification-settings") {
        if (method === "PATCH") {
          const { changes } = JSON.parse(body.toString("utf8")) as { changes: Partial<Sender>[] };
          state.choices.push(changes);
          // As the API's schema has it (modules/preferences/notification-settings/model.ts).
          if (changes.length > 100) return problem(422, "invalid_request");
          state.senders = state.senders.map((sender) => {
            const change = changes.find(({ source }) => source === sender.source);
            return change === undefined ? sender : { ...sender, ...change, chosen: true };
          });
        }
        return json({ data: state.senders });
      }
      if (path === "/me/page") return json({ visibility: "public" });
      if (path === "/me/discoverability") {
        return json({ searchEngines: false, aiSearch: false });
      }
      if (path === "/me/preferences" && state.preferences !== null) return json(state.preferences);
      if (/^\/users\/[^/]+\/relationship$/.test(path)) {
        return json({ follow: "none", friend: "none", blocked: false, muted: false });
      }
      if (path === "/me/style") return json({ accent: "default", typography: "default" });
      if (path === "/me/page/documents") {
        if (method === "GET") return json({ cards: state.cards });
        const { documents } = JSON.parse(body.toString("utf8")) as { documents: { rkey: string; cid: string }[] };
        saves.push({ by: member.handle, body: documents });
        const saved = documents.map(({ rkey, cid }, index) => ({ rkey, cid, index }));
        return json({ saved, deleted: [], conflicts: [], refused: [] });
      }
      // As the API does it: the card gets a new version, and its entry on the page comes last.
      const [, rkey] = /^\/me\/page\/cards\/([^/]+)\/visibility$/.exec(path) ?? [];
      const card = state.cards.find((each) => each.rkey === rkey);
      if (card !== undefined) {
        const { visibility: _, ...rest } = card;
        const level = (JSON.parse(body.toString("utf8")) as { visibility: OwnedCard["visibility"] | null }).visibility;
        const moved = {
          ...rest,
          cid: `${CID.slice(0, -1)}${level === null ? "a" : "e"}`,
          ...(level ? { visibility: level } : {}),
        };
        state.cards = [...state.cards.filter((each) => each !== card), moved];
        return json({ rkey, cid: moved.cid, ...(level ? { visibility: level } : {}) });
      }
      // Known only once a test says so: until then a sign-in lands on the setup roadmap.
      if (path === "/me/confirmation-methods" && state.setupDone) {
        return json({ passkeys: 1, authenticator: false, backupCodes: 0, email: null });
      }
      if (path === "/me/authenticator-registrations") return state.authenticator;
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
      // Hello, which both have added: its page is what a test sets, and each read of it and run of its backend is counted.
      if (path === "/me/plugins") {
        const installation = { enabled: true, operations: [], authorChanged: false, askAgain: false, opened: "1/p.1" };
        const about = { name: "hello", version: "3.0.0", title: "Hello", description: "", author: "did:web:unset.sh" };
        const data = [{ ...about, operations: [], ui: PLUGIN_UI, switchedOff: false, installation }];
        return json({ data, valuesStay: false, withdrawn: [] });
      }
      if (path === "/me/plugins/hello/ui") {
        state.plugin.served += 1;
        return json({ html: state.plugin.html, hash: PLUGIN_UI });
      }
      if (path === "/me/plugins/hello/settings") {
        const { settings, values } = state.plugin;
        if (method === "GET") return json({ settings, values, version: "1" });
        state.plugin.values = (JSON.parse(body.toString("utf8")) as { values: Record<string, unknown> }).values;
        return { status: 204 };
      }
      if (path === "/me/plugins/hello/invoke") {
        state.plugin.runs += 1;
        return json({ ok: true, value: "ran" });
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
