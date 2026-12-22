// What each route asks of its caller. A route added without a policy, or with another one than is written here, fails;
// so does one removed and left here. The public ones are listed in public-routes.test.ts. That a route asks what it
// declares is proved in internal-api.test.ts, and what each answer does in profile-permissions.integration.test.ts.
import { expect, test } from "bun:test";
import { plugin as pluginCalls } from "../../modules/plugin-calls/index.ts";
import { internalApi } from "./internal-api.ts";
import { type RouteAuthz, routeAuthz } from "./route-guards.ts";
import { testDeps } from "./test-deps/index.ts";

/** `caller` needs a session and answers only for it; `worker` needs the plugin worker's own token. */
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
    "DELETE /me/bookmarks/:key",
    "DELETE /me/chosen/:did",
    "DELETE /me/followers/:did",
    "DELETE /me/pictures/:file",
    "DELETE /users/:actor/:kind",
    "DELETE /users/:actor/block",
    "DELETE /users/:actor/mute",
    "GET /me/discoverability",
    "PATCH /me/page",
    "PATCH /me/page/documents",
    "PATCH /me/preferences",
    "PATCH /me/profile",
    "PATCH /me/style",
    "POST /communities",
    "POST /me/bookmarks",
    "POST /me/images",
    "POST /me/images/from-library",
    "POST /me/inbox/answers",
    "POST /me/pictures",
    "POST /reports",
    "PUT /me/chosen/:did",
    "PUT /me/discoverability",
    "PUT /me/page/cards/:rkey/visibility",
    "PUT /users/:actor/:kind",
    "PUT /users/:actor/block",
    "PUT /users/:actor/mute",
  ],
  "account manage_security": [
    "DELETE /me/agents/:clientId",
    "DELETE /me/authenticator",
    "DELETE /me/passkeys/:id",
    "DELETE /me/plugins/:name",
    "DELETE /me/security-email",
    "DELETE /me/sessions",
    "DELETE /me/sessions/:id",
    "GET /me/agent-requests",
    "GET /me/agents",
    "GET /me/confirmation-methods",
    "GET /me/passkeys",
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
  "account export": ["GET /me/export"],
  caller: [
    "DELETE /communities/:actor/avatar",
    "DELETE /communities/:actor/requests/:did",
    "DELETE /me/chat/history",
    "DELETE /me/chat/passkeys/:id",
    "DELETE /me/communities/:actor",
    "GET /communities/:actor/activity",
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
    "PATCH /communities/:actor",
    "PATCH /communities/:actor/tabs/:tab/documents",
    "POST /auth/sign-out",
    "POST /me/chat/tickets",
    "POST /me/email/check",
    "POST /me/link-previews",
    "POST /me/plugins/:name/invoke",
    "PUT /communities/:actor/avatar",
    "PUT /communities/:actor/join-form",
    "PUT /communities/:actor/members/:did",
    "PUT /me/communities/:actor",
    "PUT /me/legal",
    "PUT /me/plugins/:name/settings",
  ],
  worker: ["POST /internal/plugin-worker/run", "POST /internal/plugin-worker/schedule"],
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

test("the plugin runner's listener has one route, which its run token alone opens", async () => {
  let asked = 0;
  const app = pluginCalls({
    call: async () => {
      asked += 1;
      return { ok: false, error: "denied" };
    },
  });
  // It is not on the internal API and declares no policy, so this is also how an undeclared route reads above. The
  // token check is in the route itself.
  expect(declaredBy(app)).toEqual(["POST /plugin-calls: none declared"]);
  const response = await app.handle(
    new Request("http://backend/plugin-calls", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "sh.unset.plugin.settings.read", input: {} }),
    }),
  );
  expect([response.status, asked]).toEqual([401, 0]);
});
