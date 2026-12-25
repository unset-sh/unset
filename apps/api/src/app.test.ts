import { describe, expect, test } from "bun:test";
import type { Decision } from "./shared/authz/index.ts";
import { type Did, parseDid } from "./shared/identity/index.ts";
import { LockError } from "./libs/postgres/lock.ts";
import { LeaseError } from "./libs/postgres/work-lease.ts";
import { createLogger } from "./shared/log/index.ts";
import { routeAuthz, routeWhileInactive } from "./shared/http/route-guards.ts";
import { internalApi } from "./app.ts";
import { createServer } from "./serve.ts";
import { testDeps, WEB_ORIGIN } from "./app-tests/test-deps/index.ts";
import { PUBLIC_ROUTES } from "./app-tests/test-deps/public-routes.ts";
import { unusedCalls } from "./app-tests/test-deps/unused.ts";
import { NONCE, problemOf, post } from "./app-tests/test-deps/requests.ts";
import { samplesOf } from "./app-tests/test-deps/route-samples.ts";

describe("every refusal is an RFC 9457 problem document", () => {
  test("a path with no route, through the whole server", async () => {
    const lines: string[] = [];
    const log = createLogger({
      service: "backend",
      commit: "0".repeat(40),
      env: "test",
      write: (l) => lines.push(l),
    });
    const response = await createServer(testDeps(), log).handle(new Request("http://backend/did:plc:abc"));
    expect(response.status).toBe(404);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
    });
  });

  test("a page another change keeps busy is 503 busy with a time to try again, and is no error of ours", async () => {
    const lines: string[] = [];
    const write = (line: string) => void lines.push(line);
    const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write });
    const yes = async () => true;
    const failing = (error: Error) =>
      internalApi(
        testDeps({
          sessions: {
            current: async () => ({ did: parseDid(`did:plc:${"a".repeat(24)}`) as Did, expiresAt: new Date() }),
          },
          authorizer: { may: async () => "allow" },
          audiences: {
            publish: yes,
            withdraw: yes,
            expect: yes,
            picturesLeft: async () => ({}),
            lastTry: async () => ({ unfit: [], unread: [] }),
            run: () => Promise.reject(error),
            choose: () => Promise.reject(error),
            held: () => true,
          },
        }),
        log,
      ).handle(
        new Request("http://backend/me/page", {
          method: "PATCH",
          headers: { authorization: "Bearer token", "content-type": "application/json" },
          body: JSON.stringify({ visibility: "public" }),
        }),
      );
    for (const late of [new LeaseError("lease.busy"), new LockError("lock.timeout")]) {
      const busy = await failing(late);
      expect([busy.status, busy.headers.get("retry-after")]).toEqual([503, "2"]);
      expect(await problemOf(busy)).toEqual({
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        code: "busy",
      });
    }
    expect(lines).toEqual([]);
    const down = await failing(new LeaseError("lease.unavailable"));
    expect([down.status, down.headers.get("retry-after")]).toEqual([500, null]);
    expect(lines).toHaveLength(1);
  });

  test("a body that is not JSON is 400 invalid_request on a route that parses one", async () => {
    // Sign-in declares a body, so Elysia parses it and a malformed body is ParseError.
    const response = await post(internalApi(testDeps()), "/auth/sign-in/atproto", "{not json");
    expect(response.status).toBe(400);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      code: "invalid_request",
    });
  });

  test("malformed JSON on a route with no body schema follows the method", async () => {
    // Elysia parses a body for methods other than GET and HEAD, even when the route declares no body
    // schema, and raises ParseError. GET /health leaves the body unread.
    const app = internalApi(
      testDeps({
        ready: async () => true,
        sessions: { signOut: async () => "ok" },
      }),
    );
    const health = await app.handle(
      new Request("http://backend/health", {
        method: "GET",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
    );
    expect(health.status).toBe(200);
    const signOut = await post(app, "/auth/sign-out", "{not json");
    expect(signOut.status).toBe(400);
    expect(await problemOf(signOut)).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      code: "invalid_request",
    });
  });

  test("a body that breaks the schema is 422 and does not echo the input", async () => {
    const response = await post(internalApi(testDeps()), "/auth/sign-in/atproto", JSON.stringify({ handle: 7 }));
    expect(response.status).toBe(422);
    const text = JSON.stringify(await problemOf(response));
    expect(text).toBe(
      JSON.stringify({
        type: "about:blank",
        title: "Unprocessable Content",
        status: 422,
        code: "invalid_request",
      }),
    );
  });

  test("a sign-in without the browser's nonce is 422", async () => {
    const app = internalApi(testDeps());
    for (const body of [
      { handle: "alice.example.com" },
      { handle: "alice.example.com", nonce: "web" },
      { handle: "alice.example.com", nonce: `${NONCE}A` },
      { handle: "alice.example.com", nonce: `${NONCE.slice(1)}=` },
    ]) {
      expect((await post(app, "/auth/sign-in/atproto", JSON.stringify(body))).status).toBe(422);
    }
    const callback = { query: "code=c", nonce: "web" };
    expect((await post(app, "/auth/sign-in/atproto/callback", JSON.stringify(callback))).status).toBe(422);
  });

  test("a callback in a browser with no nonce reaches the sign-in, which ends the one it names, and is refused", async () => {
    const asked: unknown[] = [];
    const sessions = {
      ...testDeps().sessions,
      complete: async (query: string, nonce: string | undefined) => {
        asked.push([query, nonce]);
        return { ok: false, reason: "state_mismatch" } as const;
      },
    };
    const callback = JSON.stringify({ query: "code=c" });
    const answer = await post(internalApi(testDeps({ sessions })), "/auth/sign-in/atproto/callback", callback);
    expect([answer.status, ((await problemOf(answer)) as { code: string }).code]).toEqual([400, "state_mismatch"]);
    expect(asked).toEqual([["code=c", undefined]]);
  });

  test("sign-up answers the server's URL, 400 sign_up_closed when closed, and 422 without a nonce", async () => {
    const open = internalApi(
      testDeps({
        sessions: {
          create: async () => ({
            ok: true,
            url: "https://pds.example/oauth/authorize",
          }),
        },
      }),
    );
    const started = await post(open, "/auth/sign-up/atproto", JSON.stringify({ nonce: NONCE }));
    expect(started.status).toBe(200);
    expect(await started.json()).toEqual({
      url: "https://pds.example/oauth/authorize",
    });
    expect((await post(open, "/auth/sign-up/atproto", JSON.stringify({ nonce: "web" }))).status).toBe(422);
    const closed = internalApi(
      testDeps({
        sessions: {
          create: async () => ({ ok: false, reason: "sign_up_closed" }),
        },
      }),
    );
    const refused = await post(closed, "/auth/sign-up/atproto", JSON.stringify({ nonce: NONCE }));
    expect(refused.status).toBe(400);
    expect(((await problemOf(refused)) as { code: string }).code).toBe("sign_up_closed");
  });

  test("an error no handler caught is 500 failed, without its message", async () => {
    const app = internalApi(
      testDeps({
        sessions: {
          start: async () => {
            throw new Error("secret detail did:plc:abc");
          },
        },
      }),
    );
    const response = await post(
      app,
      "/auth/sign-in/atproto",
      JSON.stringify({ handle: "alice.example.com", nonce: NONCE }),
    );
    expect(response.status).toBe(500);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      code: "failed",
    });
  });

  test("a route's own refusal, and the origin gate's", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    const none = await app.handle(new Request("http://backend/me/session"));
    expect(none.status).toBe(401);
    expect(await problemOf(none)).toEqual({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      code: "no_session",
    });
    const foreign = await app.handle(
      new Request("http://backend/me/session", {
        headers: { cookie: "x=1", origin: "https://evil.example" },
      }),
    );
    expect(foreign.status).toBe(403);
    expect(((await problemOf(foreign)) as { code: string }).code).toBe("untrusted_origin");
    const ok = await app.handle(
      new Request("http://backend/me/session", {
        headers: { cookie: "x=1", origin: WEB_ORIGIN },
      }),
    );
    expect(ok.status).toBe(401);
  });

  test("a success is plain JSON", async () => {
    const app = internalApi(
      testDeps({
        sessions: {
          current: async () => ({
            did: parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did,
            expiresAt: new Date(),
          }),
          email: async () => ({ status: "unknown", asked: null }),
          legal: async () => null,
        },
      }),
    );
    const response = await app.handle(new Request("http://backend/me/session"));
    expect(response.headers.get("content-type")).toStartWith("application/json");
  });
});

describe("route access", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  // What each route declared through the authz macros (shared/http/route-guards.ts).
  const ROUTE_AUTHZ = routeAuthz(internalApi(testDeps()));
  const WHILE_INACTIVE = routeWhileInactive(internalApi(testDeps()));
  /** Each route with a request for each body it takes. */
  const SAMPLES = Object.keys(ROUTE_AUTHZ).flatMap((route) => samplesOf(route).map((sample) => ({ route, sample })));
  /** What a route asks of the authorizer: what it declares, and an active member unless it is open to an inactive one. */
  const needsOf = (route: string) => {
    const access = ROUTE_AUTHZ[route];
    if (access === undefined || access === "public") return [];
    const own = access === "caller" ? [] : [`${access.resource} ${access.action}`];
    return [...new Set([...own, ...(WHILE_INACTIVE[route] === undefined ? ["profile update"] : [])])];
  };

  test("every route says what it needs", () => {
    const undeclared = Object.entries(ROUTE_AUTHZ).filter(([, need]) => need === undefined);
    expect(undeclared).toEqual([]);
  });

  const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };
  const PROBLEM = "application/problem+json";
  /** The refusal `sample` is answered with in `app` and the operations it called, and the one its guard gives, with none. */
  const refusalOf = async (app: ReturnType<typeof internalApi>, { route, sample }: (typeof SAMPLES)[number]) => {
    unusedCalls.length = 0;
    const response = await app.handle(new Request(`http://backend${sample.path}`, sample.init));
    const type = response.headers.get("content-type");
    // Fields and not text: their order says nothing (RFC 9457, 3.1.2). A public route may answer something else.
    const body: unknown = type === PROBLEM ? await response.json() : await response.text();
    return { route, status: response.status, type, body, called: [...unusedCalls] };
  };
  const refusal = (route: string, status: number, title: string, code: string) => ({
    route,
    status,
    type: PROBLEM,
    body: { type: "about:blank", title, status, code },
    called: [],
  });

  // In the walks below testDeps leaves every operation unset, so a handler that is reached throws and the answer would
  // be 500. One called before the guard is noted, also where its error is caught. A route whose sample its schema refuses answers 422, so a new one cannot pass unasked.
  test("without a session every route but the public ones named is 401, and the authorizer is never asked", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push(`${resource.kind} ${action}`);
            return "allow";
          },
        },
      }),
    );
    for (const { route, sample } of SAMPLES) {
      if (PUBLIC_ROUTES.includes(route)) continue;
      expect(await refusalOf(app, { route, sample })).toEqual(refusal(route, 401, "Unauthorized", "no_session"));
      expect({ route, asked }).toEqual({ route, asked: [] });
    }
  });

  const UNDECIDED = [503, "Service Unavailable", "authorization_unavailable"] as const;
  test.each([
    [
      "throws is no decision",
      (): Decision => {
        // The message must not leave the process: the whole body is compared.
        throw new Error("no answer did:plc:bbbbbbbbbbbbbbbbbbbbbbbb");
      },
      UNDECIDED,
    ],
    ["answers unavailable is no decision", (): Decision => "unavailable", UNDECIDED],
    ["denies is a refusal", (): Decision => "deny", [403, "Forbidden", "forbidden"]],
  ] as const)(
    "a check that %s: each route asks once for what it declares and for an active member, a public one never, and nothing after it runs",
    async (_how, decision, [status, title, code]) => {
      const asked: unknown[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: {
            may: async (principal, action, resource) => {
              asked.push({ principal, need: `${resource.kind} ${action}`, of: resource.id });
              return decision();
            },
          },
        }),
      );
      for (const { route, sample } of SAMPLES) {
        asked.length = 0;
        const answer = await refusalOf(app, { route, sample });
        const needs = needsOf(route);
        const own = needs.map((need) => ({ principal: { kind: "member", did: ME }, need, of: ME }));
        expect({ route, asked }).toEqual({ route, asked: own });
        if (needs.length > 0) expect(answer).toEqual(refusal(route, status, title, code));
      }
    },
  );

  // Each module's routes are mounted under the origin gate (app.ts), so a module cannot leave it out.
  test("every route refuses a cookie from another origin before it runs", async () => {
    const app = internalApi(testDeps());
    for (const { route, sample } of SAMPLES) {
      const { path, init } = sample;
      const response = await app.handle(
        new Request(`http://backend${path}`, {
          ...init,
          headers: { ...init.headers, cookie: "x=1", origin: "https://evil.example" },
        }),
      );
      expect({ route, status: response.status }).toEqual({
        route,
        status: 403,
      });
      expect(((await problemOf(response)) as { code: string }).code).toBe("untrusted_origin");
    }
  });
});
