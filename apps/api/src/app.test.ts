import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "./shared/identity/index.ts";
import { LockError } from "./libs/postgres/lock.ts";
import { LeaseError } from "./libs/postgres/work-lease.ts";
import { createLogger } from "./shared/log/index.ts";
import { routeAuthz } from "./shared/http/route-guards.ts";
import { internalApi } from "./app.ts";
import { createServer } from "./serve.ts";
import { testDeps, WEB_ORIGIN } from "./app-tests/test-deps/index.ts";
import { PICTURE, requestBody, problemOf, post } from "./app-tests/test-deps/requests.ts";

/** A browser nonce: 32 bytes, base64url. */
const NONCE = `${"A".repeat(42)}Q`;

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
          audiences: { publish: yes, withdraw: yes, expect: yes, run: () => Promise.reject(error) },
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
    const callback = await post(app, "/auth/sign-in/atproto/callback", JSON.stringify({ query: "code=c" }));
    expect(callback.status).toBe(422);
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
  const bodyFor: Record<string, unknown> = {
    "POST /auth/sign-in/atproto": { handle: "alice.example.com", nonce: NONCE },
    "POST /auth/sign-up/atproto": { nonce: NONCE },
    "POST /auth/sign-in/atproto/callback": {
      query: "code=x&state=y",
      nonce: NONCE,
    },
    "PATCH /me/profile": { displayName: "Alice", cid: "" },
    "PATCH /me/page": { visibility: "public" },
    "POST /xrpc/com.atproto.space.confirmRegistration": { space: "at:space/x", token: "t", challenge: "c" },
    "POST /xrpc/com.atproto.space.notifySpaceUpdate": { space: "at:space/x", token: "t", update: {} },
    "PUT /me/legal": { terms: "2026-12-01", privacy: "2026-12-01" },
    "PATCH /me/preferences": { friendRequests: "anyone" },
    "PATCH /me/notification-settings": { changes: [{ source: "people", show: false }] },
    "PATCH /me/style": { accent: "blue", cid: "" },
    "POST /me/inbox/answers": {
      did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      kind: "friend",
      answer: "approved",
    },
    "POST /reports": {
      subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      reason: "spam",
    },
    "POST /me/link-previews": { uri: "https://news.example/a" },
    "POST /me/bookmarks": {
      subject: "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.actor.page/self",
    },
    "POST /visitor-reports": { subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", reason: "spam" },
    "POST /communities": { name: "riders", displayName: "Riders" },
    "PUT /me/discoverability": { searchEngines: true, aiSearch: false },
    "PUT /me/plugins/:name": { operations: [], author: "did:web:unset.sh" },
    "PUT /me/plugins/:name/settings": { values: {} },
    "POST /me/plugins/:name/invoke": { input: null },
    "PATCH /me/page/documents": { documents: [] },
    "PATCH /communities/:actor/tabs/:tab/documents": { documents: [] },
    "PATCH /communities/:actor": { joinPolicy: "open" },
    "PUT /communities/:actor/avatar": { draft: "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f", cid: "" },
    "PUT /communities/:actor/join-form": { rules: [], questions: [] },
    "PUT /me/page/cards/:rkey/visibility": {
      cid: "bafyreicid",
      visibility: null,
    },
    "POST /me/passkeys": { ceremony: "c", response: {} },
    "PATCH /me/passkeys/:id": { name: "Key" },
    "POST /me/passkey-assertions": { ceremony: "c", response: {} },
    "PUT /me/authenticator": { code: "123456" },
    "POST /me/security-email-registrations": { email: "a@example.com" },
    "PUT /me/security-email": { code: "123456" },
    "POST /me/confirmations": { method: "authenticator", code: "123456" },
    "POST /me/notifications/seen": {
      upTo: "00000000-0000-4000-8000-000000000001",
    },
    "POST /me/notifications/dismissals": {
      ids: ["00000000-0000-4000-8000-000000000001"],
    },
    "POST /me/images": PICTURE,
    "POST /me/images/from-library": {
      rkey: "3jzfcijpj2z2a",
      cid: "bafyreicidcidcid",
    },
    "POST /me/pictures": { draft: "00000000-0000-4000-8000-000000000001" },
    "POST /me/chat/tickets": { state: "S".repeat(43) },
    "POST /chat-door/contacts": { envelope: "a.b" },
    "POST /chat-door/names": { envelope: "a.b" },
    "POST /chat-door/devices/end": { envelope: "a.b" },
    "POST /chat-door/passkeys": { envelope: "a.b" },
    "POST /chat-door/passkeys/verify": {
      envelope: "a.b",
      assertion: {
        id: "AA",
        rawId: "AA",
        type: "public-key",
        response: {
          clientDataJSON: "AA",
          authenticatorData: "AA",
          signature: "AA",
        },
        clientExtensionResults: {},
      },
    },
    "POST /chat-door/setup": { envelope: "a.b" },
    "POST /chat-door/blocks": { envelope: "a.b" },
    "POST /chat-door/reports": { envelope: "a.b", reason: "spam", earlier: [] },
    "POST /chat-door/space-copies/status": { envelope: "a.b" },
    "POST /chat-door/space-copies": {
      envelope: "a.b",
      file: "AAAA",
      keyCount: 1,
    },
    "POST /chat-door/space-copies/read": { envelope: "a.b" },
    "POST /chat-door/media/delete": { envelope: "a.b" },
    "POST /me/agent-consents": { oauth_query: "client_id=x", accept: true },
  };
  const call = (app: ReturnType<typeof internalApi>, route: string) => {
    const [method, path] = route.split(" ") as [string, string];
    return app.handle(
      new Request(
        `http://backend${path
          .replaceAll(":id", "01")
          .replaceAll(":rkey", "3jzfcijpj2z2a")
          .replaceAll(":actor", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
          .replaceAll(":did", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
          .replaceAll(":kind", "follow")
          .replaceAll(":name", "hello")
          .replaceAll(":key", "a".repeat(32))
          .replace(":file", "bafyfile")}${route === "GET /me/agent-requests" ? "?oauth_query=client_id%3Dx" : ""}`,
        {
          method,
          ...requestBody(bodyFor[route]),
        },
      ),
    );
  };

  // What each route declared through the authz macros (shared/http/route-guards.ts).
  const ROUTE_AUTHZ = routeAuthz(internalApi(testDeps()));

  test("every route says what it needs", () => {
    const undeclared = Object.entries(ROUTE_AUTHZ).filter(([, need]) => need === undefined);
    expect(undeclared).toEqual([]);
  });

  test("a throwing check is no decision: 503, and nothing after it runs", async () => {
    // testDeps leaves the PDS, the page store, passkeys and the session list unset, so one of them being reached
    // throws and the answer would be 500. The message must not leave the process either.
    const leaked = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const app = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
        authorizer: {
          may: async () => {
            throw new Error(`no answer ${leaked}`);
          },
        },
      }),
    );
    for (const [route, access] of Object.entries(ROUTE_AUTHZ)) {
      if (access === "public" || access === "caller") continue;
      const response = await call(app, route);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      const text = await response.text();
      expect(text).not.toContain(leaked);
      expect({
        route,
        status: response.status,
        body: JSON.parse(text) as unknown,
      }).toEqual({
        route,
        status: 503,
        body: {
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          code: "authorization_unavailable",
        },
      });
    }
  });

  test("each handler asks for what its entry declares, and a public, caller or worker route never asks", async () => {
    const asked: { action: string; resource: { kind: string; id: string } }[] = [];
    const app = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push({
              action,
              resource: { kind: resource.kind, id: resource.id },
            });
            return "deny";
          },
        },
      }),
    );
    for (const [route, access] of Object.entries(ROUTE_AUTHZ)) {
      asked.length = 0;
      const response = await call(app, route);
      if (access === undefined || access === "public" || access === "caller") {
        expect({ route, asked }).toEqual({ route, asked: [] });
        continue;
      }
      expect(response.status).toBe(403);
      expect({ route, asked }).toEqual({
        route,
        asked: [
          {
            action: access.action,
            resource: { kind: access.resource, id: ME },
          },
        ],
      });
    }
  });

  // Each module's routes are mounted under the origin gate (internal-api.ts), so a module cannot leave it out.
  test("every route refuses a cookie from another origin before it runs", async () => {
    const app = internalApi(testDeps());
    for (const route of Object.keys(ROUTE_AUTHZ)) {
      const [method, path] = route.split(" ") as [string, string];
      const body = bodyFor[route];
      // Parameters that pass their route's schema, so the request reaches the origin check.
      const sample = path
        .replace(":actor", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
        .replace(":did", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
        .replace(":kind", "follow")
        .replace(":rkey", "3jzfcijpj2z2i")
        .replace(":file", "bafyfile")
        .replace(":name", "hello")
        .replace(":key", "a".repeat(32))
        .replace(":tab", "public")
        .replace(":cid", "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm")
        .concat(route === "GET /search/web" ? "?q=x" : "")
        .concat(
          route === "GET /search/media"
            ? "?" +
                new URLSearchParams({
                  path: "/image?url=https://example.com/a&h=" + "a".repeat(64),
                }).toString()
            : "",
        )
        .concat(route === "GET /discoverable-profiles" ? "?for=ai-search" : "")
        .concat(route === "GET /me/agent-requests" ? "?oauth_query=client_id%3Dx" : "");
      const response = await app.handle(
        new Request(`http://backend${sample}`, {
          method,
          ...requestBody(body),
          headers: {
            cookie: "x=1",
            origin: "https://evil.example",
            ...requestBody(body).headers,
          },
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
