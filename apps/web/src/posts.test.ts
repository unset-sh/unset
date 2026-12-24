// Every post the site takes, read from the route files themselves: each is refused from any window but the signed-in
// member's own, unless its route lists it with a reason (lib/server/http/policy.ts `takesAnyMember`). A new route or
// form action is found here without being added, and a new listed one fails until what it does is written down here.
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { policyOf } from "#lib/server/http/routes.ts";
import { naming } from "#lib/shell/opened-for.ts";
import { type ApiCall, json, ORIGIN, problem, startApi, startWeb } from "./test/built-web.ts";

// The route files are loaded for their names alone; every post goes to the built server, which has its own settings.
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
/** Signed in for the listed posts alone, so what the others spent of a member's limits does not count. */
const CLEO = "did:plc:cccccccccccccccccccccccc";
const TOKEN = `${"b".repeat(32)}.${"s".repeat(43)}=`;
const ADAS_TOKEN = `${"a".repeat(32)}.${"s".repeat(43)}=`;
const CLEOS_TOKEN = `${"c".repeat(32)}.${"s".repeat(43)}=`;
const MEMBERS: Record<string, string> = { [TOKEN]: BEN, [ADAS_TOKEN]: ADA, [CLEOS_TOKEN]: CLEO };

/** What a value in a route's address may be; an address with any other one is no route's, and fails below. */
const VALUES: Record<string, string> = {
  "[actor=actor]": BEN,
  "[name]": "notes",
  "[rkey]": "3jzfcijpj2z2a",
};
const addressOf = (route: string) =>
  route.replace(/\/\([^)]+\)/g, "").replace(/\[[^\]]+\]/g, (value) => VALUES[value] ?? value) || "/";

type Post = { readonly route: string; readonly action: string; readonly address: string };
const FILES = import.meta.glob<{ readonly actions?: object; readonly POST?: unknown }>([
  "./routes/**/+page.server.ts",
  "./routes/**/+server.ts",
]);

/** Each form action by name, `default` for the unnamed one, and an endpoint's POST as `default`. */
async function readPosts(): Promise<Post[]> {
  const found = await Promise.all(
    Object.entries(FILES).map(async ([file, load]) => {
      const route = file.slice("./routes".length, file.lastIndexOf("/")) || "/";
      const { actions = {}, POST } = await load();
      const names = [...Object.keys(actions), ...(POST === undefined ? [] : ["default"])];
      return names.map((action) => ({
        route,
        action,
        address: addressOf(route) + (action === "default" ? "" : `?/${action}`),
      }));
    }),
  );
  return found.flat();
}
const posts = await readPosts();
const listed = ({ route, action }: Post) => Object.hasOwn(policyOf(route)?.takesAnyMember ?? {}, action);

let writes: string[] = [];
/** What each call with a session no page has brought before (`first-`) said of its browser, in order. */
let brought: unknown[] = [];
let api: Awaited<ReturnType<typeof startApi>>;
let web: Awaited<ReturnType<typeof startWeb>>;

beforeAll(async () => {
  api = await startApi(({ method, path, token, headers }: ApiCall) => {
    if (method !== "GET") writes.push(`${method} ${path}`);
    if (token?.startsWith("first-") === true) brought.push(headers["browser-nonce"]);
    if (path === "/auth/sign-in/atproto/callback")
      return json({ sessionToken: "x".repeat(32), expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    if (/^\/auth\/sign-(in|up)\/atproto$/.test(path)) return json({ url: "https://pds.example/authorize" });
    if (path === "/auth/sign-out") return { status: 204 };
    if (path === "/me/notification-settings") return problem(403, "scope_missing");
    if (path !== "/me/session") return problem(404, "not_found");
    const did = token?.startsWith("first-") === true ? BEN : MEMBERS[token ?? ""];
    if (did === undefined) return problem(401, "no_session");
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    return json({ did, expiresAt, email: "confirmed", legal: AGREED_VERSIONS });
  });
  web = await startWeb({ BACKEND_URL: api.url });
});
afterAll(async () => {
  await web.stop();
  api.stop();
});

/** A script's post by default, whose refusal is its plain code; `text/html` for a form's, whose redirect is one. */
async function send(address: string, cookie?: string, accept = "*/*", fields: Record<string, string> = {}) {
  writes = [];
  const body = new URLSearchParams(fields).toString();
  const answer = await web.call(address, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      accept,
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(body.length),
      ...(cookie === undefined ? {} : { cookie: `__Host-sid=${cookie}` }),
    },
    body,
  });
  // Each cookie the answer sets, `-` before one it drops.
  const cookies = (answer.headers["set-cookie"] ?? []).map(
    (line) => `${line.includes("Max-Age=0") ? "-" : ""}${line.split("=")[0]}`,
  );
  return { status: answer.status, body: answer.body.trim(), location: answer.headers.location, writes, cookies };
}

describe("the routes' lists", () => {
  test("name only posts there are", () => {
    const named = Object.keys(FILES).flatMap((file) => {
      const route = file.slice("./routes".length, file.lastIndexOf("/")) || "/";
      return Object.keys(policyOf(route)?.takesAnyMember ?? {}).map((action) => `${route} ${action}`);
    });
    expect([...new Set(named)].sort()).toEqual(
      posts
        .filter(listed)
        .map(({ route, action }) => `${route} ${action}`)
        .sort(),
    );
  });

  test("cover every post of a route that reads no session, which the gate cannot check", () => {
    const unread = posts.filter((post) => policyOf(post.route)?.session === undefined);
    expect(unread.filter((post) => !listed(post))).toEqual([]);
  });
});

describe("every other post", () => {
  const own = posts.filter((post) => !listed(post));

  test.each(own)(
    "$route $action is refused from another member's window, and from one that names nobody",
    async (post) => {
      for (const address of [naming(post.address, ADA), post.address]) {
        expect(await send(address, TOKEN)).toMatchObject({ status: 409, body: "account.changed", writes: [] });
      }
    },
  );

  test.each(own)("$route $action goes to sign in from a member's window once nobody is signed in", async (post) => {
    const answer = await send(naming(post.address, ADA), undefined, "text/html");
    expect(answer).toMatchObject({ status: 303, location: "/login", writes: [] });
  });

  test.each(own)("$route $action passes the gate from the member's own window", async (post) => {
    const answer = await send(naming(post.address, BEN), TOKEN);
    expect(answer.body).not.toBe("account.changed");
    // To sign in, that is: "/login" or "/login?…". Reconnecting is a page of its own under it, for a member signed in.
    expect(answer.body).not.toMatch(/"location":"\/login["?]/);
  });
});

describe("a listed post, sent from Ada's window with Cleo signed in", () => {
  const CEREMONY = "c".repeat(43);
  type Listed = {
    readonly fields?: Record<string, string>;
    /** The rest of the address its page has. */
    readonly query?: string;
    readonly status?: number;
    readonly location?: string;
    /** What it asks of the API for Cleo. */
    readonly writes?: string[];
    readonly cookies?: string[];
  };
  const chat = `&state=${"s".repeat(43)}`;
  const DOES: Record<string, Listed> = {
    // Kept in this browser alone.
    "/?/theme": { fields: { theme: "dark" }, cookies: ["__Host-theme"] },
    "/home?/hidePasskey": { cookies: ["__Host-quiet"] },
    "/home?/hideStarters": { cookies: ["__Host-started"] },
    "/home?/takeBreak": { fields: { days: "7" }, cookies: ["__Host-break"] },
    "/home?/endBreak": { cookies: ["-__Host-break"] },
    "/settings/accessibility": { fields: { textSize: "text-large" }, cookies: ["__Host-access"] },
    // Names no account.
    "/client-errors": { fields: { route: "/", kind: "Error", status: "0" }, status: 204 },
    // Cleo is signed in, so no sign-in starts to replace her session.
    "/login": { fields: { handle: "ada.example.com" }, status: 303, location: "/setup/continue" },
    "/login/create": { status: 303, location: "/setup/continue" },
    // Ends Cleo's session.
    "/logout": {
      status: 303,
      location: "/signed-out",
      writes: ["POST /auth/sign-out"],
      cookies: [
        "-__Host-sid",
        "-__Host-oauth_nonce",
        "-__Host-login_target",
        "-__Host-login_next",
        "-__Host-agent_request",
        "-__Host-chat_return",
      ],
    },
    // Ask Cleo to confirm, for chat: a code goes to her address, never to Ada's. This API refuses each.
    "/chat/confirm?/passkeyOptions": { query: chat, status: 400, writes: ["POST /me/passkey-assertions/options"] },
    "/chat/confirm?/passkeyCheck": {
      query: chat,
      status: 400,
      fields: { response: "{}" },
      writes: ["POST /me/passkey-assertions"],
      cookies: ["-__Host-passkey"],
    },
    "/chat/confirm?/confirmCodeSend": { query: chat, status: 400, writes: ["POST /me/confirmation-codes"] },
    "/chat/confirm?/codeCheck": {
      query: chat,
      status: 400,
      fields: { method: "email", code: "123456" },
      writes: ["POST /me/confirmations"],
    },
  };

  test("is one of these", () => {
    const named = posts.filter(listed).map(({ address }) => address);
    expect(named.sort()).toEqual(Object.keys(DOES).sort());
  });

  test.each(Object.entries(DOES))("%s", async (address, { fields, query = "", ...does }) => {
    const { body: _, ...answer } = await send(
      naming(address + query, ADA),
      `${CLEOS_TOKEN}; __Host-passkey=${CEREMONY}`,
      "text/html",
      fields,
    );
    expect(answer).toEqual({ status: 200, location: undefined, writes: [], cookies: [], ...does });
  });
});

test('Ada\'s "Sign in again", with no script, leaves Ben signed in and starts nothing', async () => {
  const drawn = await web.call("/settings/notifications", { headers: { cookie: `__Host-sid=${ADAS_TOKEN}` } });
  const action = /<form[^>]*action="([^"]*login\/again[^"]*)"/.exec(drawn.body)?.[1] ?? "";
  expect(action).not.toBe("");
  const sent = await send(action, TOKEN, "text/html", { next: "/settings/notifications" });
  expect(sent).toMatchObject({ status: 409, writes: [], cookies: [] });
  const own = await send(action, ADAS_TOKEN, "text/html", { next: "/settings/notifications" });
  expect(own).toMatchObject({ status: 303, location: "/login/continue" });
  expect(own.writes).toContain("POST /auth/sign-in/atproto");
});

// The API signs in with a new session only where its first use says which browser it is in (apps/api, sign-in-attempts.ts),
// so every way there is to bring one says it, or that the browser has no nonce.
describe("the first call with a session names its browser", () => {
  const pages = Object.keys(
    import.meta.glob(["./routes/**/+page.svelte", "./routes/**/+page.server.ts", "./routes/**/+server.ts"]),
  ).map((file) => file.slice("./routes".length, file.lastIndexOf("/")) || "/");
  const ways = [
    ...[...new Set(pages)].map((route) => ({ route, method: "GET", address: addressOf(route) })),
    ...posts.map((post) => ({ route: post.route, method: "POST", address: naming(post.address, BEN) })),
  ].map((way) => (way.address === "/auth/callback" ? { ...way, address: "/auth/callback?code=c&state=s" } : way));
  let sent = 0;
  /** The ways known to bring one, which a check that sees no call would pass. */
  const BRING = ["GET /setup/continue", "GET /auth/callback", "POST /logout"];

  test.each(ways)("$method $address", async ({ route, method, address }) => {
    for (const nonce of ["n".repeat(43), undefined]) {
      brought = [];
      const cookie = `__Host-sid=first-${"x".repeat(32)}${sent++}${nonce === undefined ? "" : `; __Host-oauth_nonce=${nonce}`}`;
      const post = { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", "content-length": "0" };
      // An address of its own, so that no limit answers instead of the route.
      const from = `198.18.${sent >> 8}.${sent & 255}`;
      const answer = await web.call(address, {
        method,
        headers: { "x-forwarded-for": from, cookie, accept: "text/html", ...(method === "POST" ? post : {}) },
      });
      const gated = policyOf(route)?.session !== undefined;
      // A member's own limit comes after the gate's question, which is all that counts there.
      if (!gated) expect(answer.status).not.toBe(429);
      if (BRING.includes(`${method} ${route}`)) expect(brought).not.toEqual([]);
      if (brought.length === 0) continue;
      // Behind the gate its question is the first; elsewhere every call may be.
      const first = gated ? brought.slice(0, 1) : brought;
      expect(new Set(first)).toEqual(new Set([nonce ?? "none"]));
    }
  });
});
