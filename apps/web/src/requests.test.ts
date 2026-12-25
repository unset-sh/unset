// What every request to the built server keeps, whatever kind of answer it gets: the session cookie left as it is, the
// security headers, redirects to our own paths, one member's data only, deadlines, and other protocols' exact bytes.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  type Answer,
  type ApiAnswer,
  type ApiCall,
  type CallOptions,
  json,
  ORIGIN,
  problem,
  startApi,
  startWeb,
} from "./test/built-web.ts";
import { ROUTES } from "#lib/server/http/routes.ts";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";

const didOf = (name: string) => `did:plc:${name.padEnd(24, "a")}`;
/** A session token of the member `name`, as the API issues them; `use` tells one test's sessions from another's. */
let uses = 0;
const tokenOf = (name: string) => `${name}-${(uses += 1)}-`.padEnd(32, "x") + `.${"s".repeat(43)}=`;
const nameOf = (token: string) => token.slice(0, token.indexOf("-"));
const EXPIRES = new Date(Date.now() + 3 * 86_400_000).toISOString();

const calls: ApiCall[] = [];
/** What a test answers itself; anything it leaves undefined gets the usual answer. */
let special: (call: ApiCall) => ApiAnswer | undefined | Promise<ApiAnswer | undefined> = () => undefined;
const asked = (path: string) => calls.filter((call) => call.path === path);

function usual({ method, path, token }: ApiCall): ApiAnswer {
  if (path === "/official-accounts") return json({ data: [] });
  if (token === undefined) return problem(401, "no_session");
  const name = nameOf(token);
  if (path === "/me/session")
    return json({ did: didOf(name), expiresAt: EXPIRES, email: "confirmed", legal: AGREED_VERSIONS });
  if (path === "/me/profile")
    return json({ did: didOf(name), handle: `${name}.example.com`, displayName: `Name ${name}` });
  if (path === "/me/notifications" && method === "GET") return json({ data: [], count: 0 });
  if (path === "/me/page") return json({ visibility: "public" });
  if (path === "/me/page/documents") return json({ cards: [] });
  if (path === "/me/confirmation-methods")
    return json({ passkeys: 1, authenticator: false, backupCodes: 0, email: null });
  if (path === "/me/style") return json({ accent: "default", typography: "default" });
  if (path === "/me/chat/setup") return json({ state: "ready" });
  if (path === "/me/chat/count") return json({ unread: 0 });
  return problem(404, "not_found");
}

let api: Awaited<ReturnType<typeof startApi>>;
let web: Awaited<ReturnType<typeof startWeb>>;
beforeAll(async () => {
  api = await startApi(async (call) => {
    calls.push(call);
    return (await special(call)) ?? usual(call);
  });
  web = await startWeb({ BACKEND_URL: api.url, CHAT_ORIGIN: "https://chat.unset.test", REQUEST_DEADLINE_MS: "5000" });
}, 30_000);
afterAll(async () => {
  await web.stop();
  api.stop();
});
beforeEach(() => {
  calls.length = 0;
  special = () => undefined;
});

const cookieOf = (token: string) => ({ cookie: `__Host-sid=${token}` });
const form = (token: string, body = "") => ({
  method: "POST",
  headers: {
    ...cookieOf(token),
    origin: ORIGIN,
    "content-type": "application/x-www-form-urlencoded",
    "content-length": String(body.length),
  },
  body,
});
const sessionCookies = (answer: Answer) =>
  (answer.headers["set-cookie"] ?? []).filter((line) => line.startsWith("__Host-sid="));

/** Resolves once `ready` holds; it asks again until then, or fails after about three seconds. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let tries = 0; !ready(); tries += 1) {
    if (tries > 100) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test.each([
  [403, "scope_missing", 403, "community.pictures_sign_in_again"],
  [404, "not_found", 404, "http.not_found"],
  [502, "failed", 503, "service.unavailable"],
  [503, "pds_unreachable", 503, "service.unavailable"],
] as const)(
  "a picture refused with %d %s says why to its page, and no cache keeps it",
  async (status, code, ...said) => {
    special = (call) => (call.path.includes("/images/") ? problem(status, code) : undefined);
    const cid = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
    const headers = cookieOf(tokenOf("anna"));
    const answer = await web.call(`/images/${didOf("anna")}/3lbxyz2kl5c2a/${cid}`, { headers });
    expect([answer.status, answer.body.trim()]).toEqual(said);
    expect(answer.headers["cache-control"]).toBe("no-store");
  },
);

describe("the session cookie", () => {
  const image = `/images/${didOf("anna")}/3lbxyz2kl5c2a/bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm`;
  async function* parts() {
    yield Buffer.from("RIFF");
    await new Promise((resolve) => setImmediate(resolve));
    yield Buffer.from("rest");
  }
  const kinds: readonly [string, number, string, ((token: string) => CallOptions)?][] = [
    ["a page", 200, "/home"],
    ["a page's data", 200, "/home/__data.json"],
    ["a form's answer", 200, "/settings/appearance?", (token) => form(token, "theme=dark")],
    ["a redirect", 303, "/login"],
    ["an error page", 404, "/no-such-page"],
    ["a picture the API sends in parts", 200, image],
    [
      "a refusal before the route runs",
      409,
      `/settings/appearance?member=${didOf("ben")}`,
      (token) => form(token, "theme=dark"),
    ],
  ];
  // Such an answer may arrive after another tab has signed in, and would put this session over that one's.
  test.each(kinds)("is never set again by %s", async (_kind, status, path, options) => {
    special = (call) =>
      call.path.includes("/images/")
        ? { headers: { "content-type": "application/octet-stream" }, body: parts() }
        : undefined;
    const token = tokenOf("anna");
    const to = path.endsWith("?") ? `${path}member=${didOf("anna")}` : path;
    const answer = await web.call(to, options?.(token) ?? { headers: cookieOf(token) });
    expect(answer.status).toBe(status);
    expect(asked("/me/session")).toHaveLength(1);
    expect(sessionCookies(answer)).toEqual([]);
    expect(answer.headers["cache-control"]).toContain("no-store");
  });

  // The answer may come after another tab has signed in: no answer can remove only the cookie the request was sent with.
  test("stays when the API no longer knows the session, which signs nobody in", async () => {
    special = ({ path }) => (path === "/me/session" ? problem(401, "no_session") : undefined);
    const token = tokenOf("anna");
    for (const answer of [
      await web.call("/settings/privacy", { headers: cookieOf(token) }),
      await web.call(`/settings/appearance?member=${didOf("anna")}`, form(token, "theme=dark")),
    ]) {
      expect([answer.status, sessionCookies(answer)]).toEqual([303, []]);
      expect(answer.headers.location).toBe("/login?error=login.session_ended");
    }
  });
});

describe("a session made for another browser, or before this one signed out", () => {
  test.each(["/setup/continue", "/home", "/"])(
    "%s says that the sign-in did not finish here, and offers one",
    async (path) => {
      let over = false;
      special = (call) => {
        if (call.path !== "/me/session") return undefined;
        const answer = problem(401, "no_session");
        if (over) return answer;
        over = true;
        return { ...answer, headers: { ...answer.headers, "sign-in": "unfinished" } };
      };
      const headers = { ...cookieOf(tokenOf("anna")), accept: "text/html" };
      const answer = await web.call(path, { headers });
      expect([answer.status, answer.headers.location]).toEqual([303, "/login?error=login.unfinished"]);
      expect(sessionCookies(answer)).toEqual([]);
      const form = await web.call("/login?error=login.unfinished", { headers });
      expect(form.status).toBe(200);
      expect(form.body).toContain("didn't finish in this browser, so nobody is signed in here. Sign in again.");
      expect(form.body).toContain('name="handle"');
    },
  );
});

describe("two members at the same time", () => {
  test("each page shows only its own member's data", async () => {
    // Neither profile is answered before both are asked for, so the two pages are being built side by side.
    let bothAsked = () => {};
    const together = new Promise<void>((resolve) => (bothAsked = resolve));
    special = async ({ path }) => {
      if (path !== "/me/profile") return undefined;
      if (asked("/me/profile").length === 2) bothAsked();
      await together;
      return undefined;
    };
    const names = ["anna", "ben"];
    const pages = await Promise.all(names.map((name) => web.call("/home", { headers: cookieOf(tokenOf(name)) })));
    for (const [at, name] of names.entries()) {
      const other = names[1 - at] as string;
      expect(pages[at]?.body).toContain(`Name ${name}`);
      expect(pages[at]?.body).not.toContain(`Name ${other}`);
      expect(pages[at]?.body).not.toContain(didOf(other));
    }
  });

  test("one member's failed read leaves the other's page whole", async () => {
    special = ({ path, token }) =>
      path === "/me/profile" && nameOf(token ?? "") === "ben" ? problem(503, "failed") : undefined;
    const [anna, ben] = await Promise.all(
      ["anna", "ben"].map((name) => web.call("/home", { headers: cookieOf(tokenOf(name)) })),
    );
    expect(anna?.body).toContain("Name anna");
    expect(ben?.status).toBe(200);
    expect(ben?.body).not.toContain("Name anna");
  });
});

test("the largest search settings are read whole: every source of a full catalog, and both saved lists to remove", async () => {
  // As long as each may be: 100 characters in the catalog, 100 bytes in what a member saved.
  const names = (from: number, characters: number) =>
    Array.from({ length: 500 }, (_, index) => `${"界".repeat(characters)}${String(from + index).padStart(4, "0")}`);
  const [chosen, on, off] = [names(0, 96), names(1000, 32), names(2000, 32)];
  special = ({ path }) => {
    if (path === "/me/preferences") return json({});
    if (path !== "/search/capabilities") return undefined;
    const offered = { languages: [], language: false, safeSearch: true, freshness: true, paging: true };
    return json({
      ...{ categories: ["web", "news"], media: false, languages: [], freshness: ["anytime"], safeSearch: [1] },
      defaultSafeSearch: 1,
      engines: chosen.map((name) => ({
        ...offered,
        name,
        categories: ["web"],
        defaultEnabled: true,
        available: true,
      })),
    });
  };
  const shown = { category: "web", language: "default", freshness: "anytime", safeSearch: "1" };
  const fields = new URLSearchParams({ ...shown, sourcesPresent: "1" });
  for (const [name, value] of Object.entries(shown)) fields.append(`${name}Was`, value);
  for (const name of chosen) fields.append("enabledSources", name);
  for (const name of [...on, ...off]) fields.append("removeUnavailable", name);
  for (const name of on) fields.append("enabledEnginesWas", name);
  for (const name of off) fields.append("disabledEnginesWas", name);
  const body = fields.toString();
  expect(body.length).toBeGreaterThan(1024 * 1024);
  expect(body.length).toBeLessThan(ROUTES["/(app)/settings/search"].maxBody ?? 0);
  await web.call(`/settings/search?/save&member=${didOf("anna")}`, form(tokenOf("anna"), body));
  const [saved] = asked("/me/preferences").filter(({ method }) => method === "PATCH");
  expect(JSON.parse(saved?.body.toString("utf8") ?? "null")).toEqual({
    searchEnabledEngines: [],
    searchDisabledEngines: [],
    was: { searchEnabledEngines: on, searchDisabledEngines: off },
  });
});

describe("deadlines and callers who leave", () => {
  /** The API never answers `path`; `hungUp` counts the calls web gave up on. */
  function silent(path: string) {
    const seen = { hungUp: 0 };
    special = (call) => {
      if (call.path !== path) return undefined;
      return call.hungUp.then(() => {
        seen.hungUp += 1;
        return problem(503, "failed");
      });
    };
    return seen;
  }

  test("a request past its deadline is answered 503, and its API call is stopped", async () => {
    const seen = silent("/me/style");
    const headers = cookieOf(tokenOf("anna"));
    const started = performance.now();
    const answer = await web.call("/settings/appearance", { headers });
    expect(performance.now() - started).toBeGreaterThan(4_500);
    expect(answer.status).toBe(503);
    expect(answer.body).toContain("That took too long. Try again.");
    await until(() => seen.hungUp === 1, "the API call was stopped");
  }, 15_000);

  describe("an API process that dies on a call", () => {
    /** Takes the call to `path` and closes the connection without an answer. */
    const dies = (method: string, path: string) => {
      special = (call) => {
        if (call.method === method && call.path === path) throw new Error("gone");
        return undefined;
      };
    };

    test("leaves a page that says to try again", async () => {
      dies("GET", "/me/style");
      const answer = await web.call("/settings/appearance", { headers: cookieOf(tokenOf("anna")) });
      expect(answer.status).toBe(503);
      expect(answer.body).toContain("This is unavailable right now. Try again soon.");
      expect(answer.body).not.toContain("Something went wrong");
    });

    test("leaves a save that nobody calls failed", async () => {
      dies("PATCH", "/me/style");
      const fields = "was-cid=&was-accent=default&was-typography=default&accent=blue&typography=default";
      const answer = await web.call(`/settings/appearance?member=${didOf("anna")}`, form(tokenOf("anna"), fields));
      expect(asked("/me/style").filter(({ method }) => method === "PATCH")).toHaveLength(1);
      expect(answer.status).toBe(503);
      expect(answer.body).toContain("whether it went through");
      expect(answer.body).not.toContain("This is unavailable right now");
    });
  });

  test("a sign-out past its deadline does not send back the session it may have ended", async () => {
    const seen = silent("/auth/sign-out");
    const answer = await web.call(`/logout?member=${didOf("anna")}`, form(tokenOf("anna"), ""));
    await until(() => seen.hungUp === 1, "the sign-out was asked and given up on");
    expect(answer.status).toBe(503);
    // The API may have done it all the same, so it is not called failed.
    expect(answer.body).toContain("whether it went through");
    expect(answer.body).not.toContain("Try again.");
    expect(sessionCookies(answer)).toEqual([]);
  }, 15_000);

  test.each(["/me/session", "/me/style"])(
    "a caller who leaves stops the call to %s and stays signed in",
    async (path) => {
      const seen = silent(path);
      const token = tokenOf("anna");
      const leaving = new AbortController();
      const left = web.call("/settings/appearance", { headers: cookieOf(token), signal: leaving.signal });
      await until(() => asked(path).length === 1, `web asked for ${path}`);
      leaving.abort();
      await expect(left).rejects.toThrow();
      // Well inside the five-second deadline, so it is the leaving that stopped it.
      await until(() => seen.hungUp === 1, "the API call was stopped");
      special = () => undefined;
      const next = await web.call("/settings/appearance", { headers: cookieOf(token) });
      expect(next.status).toBe(200);
      expect(sessionCookies(next).filter((line) => line.includes("Max-Age=0"))).toEqual([]);
    },
  );
});

describe("redirects", () => {
  const elsewhere = [
    "//evil.example",
    "https://evil.example/",
    "/\\evil.example",
    "/%0d%0aevil",
    "javascript:alert(1)",
  ];

  test.each(elsewhere)("the way back %s never leads off this site", async (next) => {
    const answer = await web.call(`/login?${new URLSearchParams({ next })}`);
    const kept = (answer.headers["set-cookie"] ?? []).find((line) => line.startsWith("__Host-login_next="));
    const stored = kept?.split(";")[0] ?? `__Host-login_next=${encodeURIComponent(next)}`;
    const landed = await web.call("/setup/continue", {
      headers: { cookie: `${cookieOf(tokenOf("anna")).cookie}; ${stored}` },
    });
    expect(landed.status).toBe(303);
    expect(new URL(landed.headers.location ?? "", ORIGIN).origin).toBe(ORIGIN);
    expect(landed.headers.location).not.toMatch(/^\/[/\\]/);
  });

  test("a page a visitor asked for is where sign-in returns them", async () => {
    const answer = await web.call("/settings/privacy?from=mail");
    expect(answer.headers.location).toBe("/login");
    const kept = (answer.headers["set-cookie"] ?? []).find((line) => line.startsWith("__Host-login_next=")) ?? "";
    const landed = await web.call("/setup/continue", {
      headers: { cookie: `${cookieOf(tokenOf("anna")).cookie}; ${kept.split(";")[0]}` },
    });
    expect(landed.headers.location).toBe("/settings/privacy?from=mail");
  });
});

describe("an agent's authorization", () => {
  const PATH = "/api/auth/oauth2/authorize";
  /** Parts of an answer that no log line may hold. */
  const UNLOGGED = ["c0de-of-the-agent", "st4te-of-the-agent", "agent.example"];
  /** The answer when the API sends the browser to `location`, for a signed-in member, once its log line is written. */
  async function sentTo(location: string) {
    special = ({ path }) => (path === PATH ? { status: 302, headers: { location } } : undefined);
    const lines = () => web.log.text.split(`"route":"${PATH}"`).length;
    const before = lines();
    const answer = await web.call(`${PATH}?client_id=agent&state=st4te-of-the-agent`, {
      headers: cookieOf(tokenOf("anna")),
    });
    await until(() => lines() > before, "the request was logged");
    for (const part of UNLOGGED) expect(web.log.text).not.toContain(part);
    return answer;
  }

  test.each([
    "https://agent.example/callback?code=c0de-of-the-agent&state=a%2Fb%3D%3D&iss=https%3A%2F%2Funset.test",
    "http://127.0.0.1:3334/callback?code=c0de-of-the-agent&state=st4te-of-the-agent",
    "com.agent.app:/callback?code=c0de-of-the-agent&state=st4te-of-the-agent",
    "https://agent.example/callback?error=access_denied&error_description=User+denied+access&state=st",
    // Characters no header may hold, as an address writes them: raw, they would cost the answer its headers.
    "https://agent.example/callback%01?code=c0de-of-the-agent&state=%01%0D%0Aset-cookie:%20a=b%7F",
  ])("the browser goes back to the agent at %s, unchanged and in no log", async (location) => {
    const answer = await sentTo(location);
    expect({ status: answer.status, location: answer.headers.location }).toEqual({ status: 302, location });
    expect(answer.headers["cache-control"]).toContain("no-store");
    expect(answer.headers["content-security-policy"]).toBeDefined();
  });

  test("a member who still has to answer goes to /connect with the whole signed request", async () => {
    const location = `/connect?${new URLSearchParams({ client_id: "agent", state: "s".repeat(600), sig: "a/b+c=" })}`;
    const answer = await sentTo(location);
    expect({ status: answer.status, location: answer.headers.location }).toEqual({ status: 302, location });
  });

  test.each([
    "javascript:alert(1)",
    "data:text/html,hello",
    "file:///etc/hosts",
    "intent://agent.example/#Intent;end",
    "https://unset.test@agent.example/callback?code=c0de-of-the-agent",
    "https://user:secret@agent.example/callback",
    "//agent.example/callback?code=c0de-of-the-agent",
    "/\\agent.example/callback",
    "http://agent.example/callback?code=c0de-of-the-agent",
    "https://",
    "callback?code=c0de-of-the-agent",
    "/settings/account",
    `${ORIGIN}/api/auth/error?error=invalid_redirect`,
  ])("the address %s is refused, and the answer does not repeat it", async (location) => {
    const answer = await sentTo(location);
    expect({ status: answer.status, location: answer.headers.location }).toEqual({ status: 400, location: undefined });
    expect(answer.body).toContain("Start connecting again from the app.");
    expect(answer.body).not.toContain(location);
  });

  test("a request the API answers with an error sends the browser nowhere", async () => {
    special = ({ path }) => (path === PATH ? problem(400, "invalid_request") : undefined);
    const answer = await web.call(`${PATH}?client_id=agent`);
    expect({ status: answer.status, location: answer.headers.location }).toEqual({ status: 400, location: undefined });
  });
});

describe("other protocols' documents and calls", () => {
  /** Bytes no re-encoding leaves alone: odd spacing, an escape, a non-ASCII letter and a trailing newline. */
  const DOCUMENT = '{ "b":1,\n\t"a": "\\u00e9 é" ,"n":1.0}\n';

  test("the service's DID document says what the API's does", async () => {
    special = ({ path }) =>
      path === "/auth/service-did-document"
        ? { headers: { "content-type": "application/json" }, body: DOCUMENT }
        : undefined;
    const answer = await web.call("/.well-known/did.json", { headers: cookieOf(tokenOf("anna")) });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual(JSON.parse(DOCUMENT));
    expect(answer.headers["content-type"]).toBe("application/json");
  });

  test("the site's own name leads to the DID its document has, as a handle does", async () => {
    let answer = problem(404, "not_found");
    special = ({ path }) => (path === "/auth/service-did-document" ? answer : undefined);
    expect((await web.call("/.well-known/atproto-did")).status).toBe(404);
    answer = {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "did:web:unset.test", alsoKnownAs: ["at://unset.test"] }),
    };
    const named = await web.call("/.well-known/atproto-did");
    expect({ status: named.status, body: named.body }).toEqual({ status: 200, body: "did:web:unset.test" });
    expect(named.headers["content-type"]).toMatch(/^text\/plain/);
    answer = problem(503, "failed");
    expect((await web.call("/.well-known/atproto-did")).status).toBe(503);
  });

  test("browsers read which origins may use a passkey of this site", async () => {
    const answer = await web.call("/.well-known/webauthn");
    expect(answer.body).toBe('{"origins":["https://chat.unset.test"]}');
    expect(answer.headers["content-type"]).toMatch(/^application\/json/);
  });

  const CALLS: readonly [string, string][] = [
    ["GET", "/.well-known/oauth-authorization-server/api/auth"],
    ["GET", "/.well-known/oauth-protected-resource/mcp"],
    ["GET", "/.well-known/oauth-protected-resource"],
    ["POST", "/api/auth/oauth2/token"],
    ["POST", "/api/auth/oauth2/revoke"],
    ["POST", "/mcp"],
    ["POST", "/xrpc/com.atproto.space.confirmRegistration"],
    ["POST", "/xrpc/com.atproto.space.notifySpaceUpdate"],
  ];
  test.each(CALLS)("%s %s passes both ways byte for byte, without cookies", async (method, path) => {
    const sent = Buffer.concat([Buffer.from("a=%2B+b&c=é\r\n"), Buffer.from([0, 255, 128])]);
    const back = Buffer.concat([Buffer.from(DOCUMENT), Buffer.from([255, 0])]);
    special = (call) =>
      call.path === path
        ? {
            status: 207,
            headers: {
              "content-type": "application/x-odd; v=1",
              "www-authenticate": 'Bearer realm="x"',
              "set-cookie": "a=b",
            },
            body: back,
          }
        : undefined;
    const answer = await web.call(`${path}?q=%2F+a&q=b`, {
      method,
      headers: {
        ...cookieOf(tokenOf("anna")),
        authorization: "DPoP token",
        dpop: "proof",
        ...(method === "POST"
          ? { "content-type": "application/x-sent; v=2", "content-length": String(sent.length) }
          : {}),
      },
      ...(method === "POST" ? { body: sent } : {}),
    });
    const [got, ...more] = asked(path);
    expect(more).toEqual([]);
    expect({ method: got?.method, search: got?.search }).toEqual({ method, search: "?q=%2F+a&q=b" });
    expect(got?.body).toEqual(method === "POST" ? sent : Buffer.alloc(0));
    expect(got?.headers).toMatchObject({ authorization: "DPoP token", dpop: "proof" });
    expect(got?.headers.cookie).toBeUndefined();
    expect({ status: answer.status, bytes: answer.bytes }).toEqual({ status: 207, bytes: back });
    expect(answer.headers).toMatchObject({
      "content-type": "application/x-odd; v=1",
      "www-authenticate": 'Bearer realm="x"',
    });
    expect(answer.headers["set-cookie"]).toBeUndefined();
  });

  test("an answer the API breaks off reaches the agent as broken off, not as complete", async () => {
    async function* events() {
      yield Buffer.from("data: 1\n\n");
      await until(() => arrived, "the agent got the first part");
      throw new Error("the API's stream broke");
    }
    let arrived = false;
    special = ({ path }) =>
      path === "/mcp" ? { headers: { "content-type": "text/event-stream" }, body: events() } : undefined;
    const broken = web.call("/mcp", {
      method: "POST",
      headers: { "content-length": "2" },
      body: "{}",
      onChunk: () => (arrived = true),
    });
    await expect(broken).rejects.toThrow();
    expect(arrived).toBe(true);
    expect((await web.call("/health")).status).toBe(200);
  });

  test.each(["before the answer", "while the answer streams"])(
    "an agent who leaves %s stops the call to the API",
    async (when) => {
      const streams = when.startsWith("while");
      let stopped = false;
      special = ({ path, hungUp }) => {
        if (path !== "/mcp") return undefined;
        const over = hungUp.then(() => {
          stopped = true;
          return problem(503, "failed");
        });
        async function* events() {
          yield Buffer.from("data: 1\n\n");
          await over;
        }
        return streams ? { headers: { "content-type": "text/event-stream" }, body: events() } : over;
      };
      const leaving = new AbortController();
      const left = web.call("/mcp", {
        method: "POST",
        headers: { "content-length": "2" },
        body: "{}",
        signal: leaving.signal,
        ...(streams ? { onChunk: () => leaving.abort() } : {}),
      });
      if (!streams) {
        await until(() => asked("/mcp").length === 1, "web passed the call on");
        leaving.abort();
      }
      await expect(left).rejects.toThrow();
      await until(() => stopped, "the API call was stopped");
    },
  );
});

describe("what a browser never receives", () => {
  const PRIVATE = ["BACKEND_URL", "BACKEND_TLS", "VALKEY_", "RATE_LIMIT_KEY", "TRUSTED_PROXY"];

  /** The text files under `folder`, each with the private settings it names. */
  const settingsNamedIn = (folder: string) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(?:js|css|html|json|map)$/.test(name))
      .map((name) => {
        const text = readFileSync(join(folder, name), "utf8");
        return { name, found: PRIVATE.filter((word) => text.includes(word)) };
      });

  test("the browser's files name no private setting", () => {
    const files = settingsNamedIn(join(import.meta.dirname, "..", "build", "client"));
    // The build is there: it holds the script every page starts with.
    expect(files.map(({ name }) => name)).toContainEqual(
      expect.stringMatching(/^_app\/immutable\/entry\/start\.[^/]+\.js$/),
    );
    expect(files.filter(({ found }) => found.length > 0)).toEqual([]);
  });

  test("a private setting is found in any file a build may put it in, however deep", () => {
    const folder = mkdtempSync(join(tmpdir(), "browser-files-"));
    try {
      const put = (name: string, text: string) => writeFileSync(join(folder, name), text);
      mkdirSync(join(folder, "_app", "immutable"), { recursive: true });
      put("_app/immutable/a.js", 'const a={}.BACKEND_URL??"";export{a as b};');
      put("_app/immutable/a.js.map", '{"sourcesContent":["env.RATE_LIMIT_KEY"]}');
      put("_app/env.json", '{"VALKEY_URL":"","TRUSTED_PROXY_MODE":"socket"}');
      put("page.html", "<script>window.BACKEND_TLS=1</script>");
      put("a.css", ".backend_url{color:red}");
      put("clean.js", "const url=location.origin,proxy=new Proxy({},{});");
      expect(settingsNamedIn(folder).toSorted((one, other) => one.name.localeCompare(other.name))).toEqual([
        { name: "_app/env.json", found: ["VALKEY_", "TRUSTED_PROXY"] },
        { name: "_app/immutable/a.js", found: ["BACKEND_URL"] },
        { name: "_app/immutable/a.js.map", found: ["RATE_LIMIT_KEY"] },
        { name: "a.css", found: [] },
        { name: "clean.js", found: [] },
        { name: "page.html", found: ["BACKEND_TLS"] },
      ]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  test.each(["/home", "/home/__data.json", "/settings/appearance", "/no-such-page"])(
    "%s names no API address, session or setting",
    async (path) => {
      const token = tokenOf("anna");
      const { body } = await web.call(path, { headers: cookieOf(token) });
      for (const word of [...PRIVATE, new URL(api.url).host, token]) expect(body).not.toContain(word);
    },
  );

  test.each(["/home", "/me/@anna.example.com", "/settings/profile", "/settings/blocked"])(
    "%s leaves out a field of the API's answer that no page names",
    async (path) => {
      const person = { did: didOf("ben"), handle: "ben.example.com", displayName: "Ben", unnamed: "for-the-server" };
      special = (call) => {
        if (call.path === "/me/hidden") return json({ blocked: [person], muted: [person] });
        return call.path === "/me/profile"
          ? json({ ...person, did: didOf("anna"), handle: "anna.example.com" })
          : undefined;
      };
      const headers = cookieOf(tokenOf("anna"));
      const answers = [await web.call(path, { headers }), await web.call(`${path}/__data.json`, { headers })];
      for (const { status, body } of answers) {
        expect(status).toBe(200);
        expect(body).toContain("Ben");
        expect(body).not.toContain("for-the-server");
      }
    },
  );
});

describe("security headers", () => {
  const EVERYWHERE = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "strict-transport-security": "max-age=86400; includeSubDomains",
    "x-robots-tag": "noindex",
  };
  /** An address of the route `id`, with a value of the right shape for each parameter. */
  const addressOf = (id: string) =>
    id
      .replaceAll(/\/\([^)]+\)/g, "")
      .replaceAll(/\[actor=actor\]|\[did\]/g, didOf("anna"))
      .replace("[document=legal]", "privacy")
      .replaceAll(/\[[^\]]+\]/g, "hello") || "/";

  test.each(Object.keys(ROUTES))("%s keeps them for a visitor and a member", async (id) => {
    const answers = [
      await web.call(addressOf(id)),
      await web.call(addressOf(id), { headers: cookieOf(tokenOf("anna")) }),
    ];
    for (const { headers } of answers) {
      expect(headers).toMatchObject(EVERYWHERE);
      expect(headers["x-frame-options"]).toMatch(/^(?:DENY|SAMEORIGIN)$/);
      const csp = String(headers["content-security-policy"]);
      expect(csp).toMatch(/(?:^|; )default-src 'none'/);
      // A plugin's page may run its own script, and only in a sandbox with no origin.
      const inline = /script-src[^;]*'unsafe-(?:inline|eval)'/.test(csp);
      expect(inline).toBe(csp.startsWith("sandbox allow-scripts; "));
      expect(headers["x-sveltekit-page"]).toBeUndefined();
    }
  });
});

describe("an avatar the viewer may not see", () => {
  const CID = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
  /** The API's answers for ben, who has a photo it refuses; nobody else is known to it. */
  const ben = ({ path }: ApiCall) =>
    decodeURIComponent(path) === "/users/ben.example.com/profile"
      ? json({
          did: didOf("ben"),
          handle: "ben.example.com",
          avatar: CID,
          cards: [],
          search: { indexable: false },
          style: { accent: "default", typography: "default" },
        })
      : /^\/(?:users|communities)\//.test(path)
        ? problem(404, "not_found")
        : undefined;
  /** An answer without what differs between any two requests. */
  const told = ({ status, headers, bytes }: Answer) => {
    const { date: _date, "x-request-id": _id, "server-timing": _timing, ...rest } = headers;
    return { status, headers: rest, bytes: bytes.toString("hex") };
  };

  test("is answered as one of a member without a photo and of nobody", async () => {
    special = ben;
    const refused = told(await web.call(`/avatars/${didOf("ben")}?v=${CID}`));
    expect(refused).toMatchObject({
      status: 200,
      headers: { "content-type": "image/png", "cache-control": "no-store" },
    });
    expect(told(await web.call(`/avatars/${didOf("carl")}`))).toEqual(refused);
    expect(told(await web.call(`/avatars/${didOf("nobody")}?v=${CID}`))).toEqual(refused);
  });

  test("leaves the generated avatar on the page of a member who is shown, and nothing on one who is not", async () => {
    special = ben;
    const shown = await web.call("/@ben.example.com");
    expect(shown.status).toBe(200);
    expect(shown.body).toContain("data-generated-avatar");
    const hidden = await web.call("/@gone.example.com");
    expect(hidden.status).toBe(404);
    expect(hidden.body).not.toMatch(/data-generated-avatar|\/avatars\//);
  });
});
