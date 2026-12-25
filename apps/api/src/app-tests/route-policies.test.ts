// What each route asks of its caller. Only this list says which action that is: app.test.ts takes it from the route
// itself, so a route that names the wrong one passes there and fails here. A route added without a policy, or with another one than is written here, fails;
// so does one removed and left here. The public ones are listed in test-deps/public-routes.ts. That a route asks what it
// declares is proved in app.test.ts, and what each answer does in profile-permissions.integration.test.ts.
import { expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { type RouteAuthz, routeAuthz, routeWhileInactive } from "../shared/http/route-guards.ts";
import { OPEN_WHILE_INACTIVE } from "./test-deps/inactive-routes.ts";
import { testDeps } from "./test-deps/index.ts";
import { sampleOf } from "./test-deps/route-samples.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;

/** `caller` needs a session, of an active member unless inactive-routes.ts names the route, and answers only for it. */
const POLICIES: Readonly<Record<string, readonly string[]>> = {
  "profile read": [
    "GET /me/bookmarks",
    "GET /me/chosen",
    "GET /me/hidden",
    "GET /me/page",
    "GET /me/page/documents",
    "GET /me/pictures",
    "GET /me/preferences",
    "GET /me/profile",
    "GET /me/style",
    "GET /me/trust",
    "GET /users/:actor/identity",
    "GET /users/:actor/relationship",
  ],
  "profile update": [
    "DELETE /communities/:actor/avatar",
    "DELETE /communities/:actor/requests/:did",
    "DELETE /me/chosen/:did",
    "DELETE /me/followers/:did",
    "DELETE /me/pictures/:file",
    "DELETE /users/:actor/:kind",
    "DELETE /users/:actor/block",
    "DELETE /users/:actor/mute",
    "GET /me/discoverability",
    "PATCH /communities/:actor",
    "PATCH /communities/:actor/tabs/:tab/documents",
    "PATCH /me/page",
    "PATCH /me/page/documents",
    "PATCH /me/preferences",
    "PATCH /me/profile",
    "PATCH /me/style",
    "POST /communities",
    "POST /me/bookmarks",
    "POST /me/bookmarks/removals",
    "POST /me/images",
    "POST /me/images/from-library",
    "POST /me/inbox/answers",
    "POST /me/pictures",
    "POST /me/pictures/:file/keep",
    "POST /reports",
    "PUT /communities/:actor/avatar",
    "PUT /communities/:actor/join-form",
    "PUT /communities/:actor/members/:did",
    "PUT /me/chosen/:did",
    "PUT /me/communities/:actor",
    "PUT /me/discoverability",
    "PUT /me/page/cards/:rkey/visibility",
    "PUT /me/plugins/:name/settings",
    "PUT /users/:actor/:kind",
    "PUT /users/:actor/block",
    "PUT /users/:actor/mute",
  ],
  "account manage_security": [
    "DELETE /me/agents/:clientId",
    "DELETE /me/authenticator",
    "DELETE /me/passkeys/:id",
    "DELETE /me/plugin-data/:key",
    "DELETE /me/plugins/:name",
    "DELETE /me/security-email",
    "DELETE /me/sessions",
    "DELETE /me/sessions/:id",
    "GET /me/agent-requests",
    "GET /me/agents",
    "GET /me/confirmation-methods",
    "GET /me/passkeys",
    "GET /me/plugin-data",
    "GET /me/plugins",
    "GET /me/sessions",
    "PATCH /me/passkeys/:id",
    "POST /me/agent-consents",
    "POST /me/authenticator-registrations",
    "POST /me/backup-codes",
    "POST /me/confirmation-codes",
    "POST /me/confirmations",
    "POST /me/passkey-assertions",
    "POST /me/passkey-assertions/options",
    "POST /me/passkey-registrations",
    "POST /me/passkeys",
    "POST /me/security-email-registrations",
    "PUT /me/authenticator",
    "PUT /me/plugins/:name",
    "PUT /me/security-email",
  ],
  "account read_notifications": ["GET /me/inbox", "GET /me/notification-settings", "GET /me/notifications"],
  "account manage_notifications": [
    "PATCH /me/notification-settings",
    "POST /me/notifications/dismissals",
    "POST /me/notifications/seen",
  ],
  "account delete": [
    "DELETE /me/account",
    "DELETE /me/account/deletion-request",
    "GET /me/account/deletion-request",
    "POST /me/account/deletion-request",
  ],
  "account export": ["POST /me/export"],
  caller: [
    "DELETE /me/chat/history",
    "DELETE /me/chat/passkeys/:id",
    "DELETE /me/communities/:actor",
    "GET /communities/:actor/activity",
    "GET /communities/:actor/avatar",
    "GET /communities/:actor/members",
    "GET /communities/:actor/tabs/:tab",
    "GET /communities/:actor/tabs/:tab/documents",
    "GET /communities/:actor/tabs/:tab/pictures",
    "GET /me/chat/count",
    "GET /me/chat/passkeys",
    "GET /me/chat/setup",
    "GET /me/communities",
    "GET /me/communities/:actor",
    "GET /me/plugins/:name/settings",
    "GET /me/plugins/:name/ui",
    "GET /me/session",
    "GET /me/sign-in-server",
    "GET /search/capabilities",
    "GET /search/media",
    "GET /search/web",
    "GET /users/:actor/chat-contact",
    "POST /auth/sign-out",
    "POST /me/chat/tickets",
    "POST /me/email/check",
    "POST /me/link-previews",
    "POST /me/plugins/:name/invoke",
    "POST /me/reconnect",
    "PUT /me/legal",
  ],
};

const named = (policy: RouteAuthz | undefined) =>
  policy === undefined ? "none declared" : typeof policy === "string" ? policy : `${policy.resource} ${policy.action}`;

/** Each route that is not public with its policy, one per line. */
const declaredBy = (app: Parameters<typeof routeAuthz>[0]) =>
  Object.entries(routeAuthz(app))
    .filter(([, policy]) => policy !== "public")
    .map(([route, policy]) => `${route}: ${named(policy)}`)
    .toSorted();

test("every route that is not public has the policy written here", () => {
  const written = Object.entries(POLICIES).flatMap(([policy, routes]) => routes.map((route) => `${route}: ${policy}`));
  expect(declaredBy(internalApi(testDeps()))).toEqual(written.toSorted());
});

test("the routes open to an inactive member are the ones named, each for its reason", () => {
  const written = Object.entries(OPEN_WHILE_INACTIVE).flatMap(([why, routes]) => routes.map((at) => `${at}: ${why}`));
  const declared = Object.entries(routeWhileInactive(internalApi(testDeps())))
    .filter(([, why]) => why !== undefined)
    .map(([route, why]) => `${route}: ${why ?? ""}`);
  expect(declared.toSorted()).toEqual(written.toSorted());
});

test("a route that declares no policy is listed as such", () => {
  const forgotten = { method: "GET", path: "/forgotten", hooks: { detail: { summary: "Forgotten" } } };
  expect(declaredBy({ routes: [forgotten] })).toEqual(["GET /forgotten: none declared"]);
});

/** Routes that change something and are asked for with nothing in the body. */
const TAKES_NOTHING = [
  "POST /auth/sign-out",
  "POST /me/account/deletion-request",
  "POST /me/authenticator-registrations",
  "POST /me/backup-codes",
  "POST /me/confirmation-codes",
  "POST /me/email/check",
  "POST /me/passkey-assertions/options",
  "POST /me/passkey-registrations",
  "POST /me/pictures/:file/keep",
  "PUT /communities/:actor/members/:did",
  "PUT /me/chosen/:did",
  "PUT /users/:actor/:kind",
  "PUT /users/:actor/block",
  "PUT /users/:actor/mute",
];

/** Routes that read a body no schema of ours describes, and what checks it instead. */
const CHECKED_ELSEWHERE: Readonly<Record<string, string>> = {
  "POST /me/images": "a picture's bytes, counted as they arrive and decoded by the image worker",
  "POST /api/auth/oauth2/token": "Better Auth's OAuth server reads the form by its own schema",
  "POST /api/auth/oauth2/revoke": "Better Auth's OAuth server reads the form by its own schema",
  "POST /mcp": "the MCP SDK reads the message by the protocol's schema, once the access token is accepted",
};

test("every route that may take a body says what it holds, or is listed here with what checks it", () => {
  const silent = internalApi(testDeps())
    .routes.filter(({ method, hooks }) => {
      const { body } = (hooks ?? {}) as { body?: unknown };
      return ["POST", "PUT", "PATCH"].includes(method) && body === undefined;
    })
    .map(({ method, path }) => `${method} ${path}`);
  expect(silent.toSorted()).toEqual(Object.keys(CHECKED_ELSEWHERE).toSorted());
});

test("a route that takes nothing refuses a body, and runs without one", async () => {
  // Signed in and allowed, so what is left to refuse is the body. What the routes then ask for is not there: 500 or 503.
  const app = internalApi(
    testDeps({
      sessions: { current: () => Promise.resolve({ did: ME, expiresAt: new Date() }) },
      authorizer: { may: () => Promise.resolve("allow") },
    }),
  );
  for (const route of TAKES_NOTHING) {
    const { path, init } = sampleOf(route);
    const answered = async (sent: RequestInit) =>
      (await app.handle(new Request(`http://backend${path}`, { ...init, ...sent }))).status;
    const headers = { "content-type": "application/json" };
    for (const body of ["{}", "null", '{"did":"did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"}'])
      expect({ route, body, status: await answered({ body, headers }) }).toEqual({ route, body, status: 422 });
    expect({ route, refused: [400, 415, 422].includes(await answered({})) }).toEqual({ route, refused: false });
  }
});
