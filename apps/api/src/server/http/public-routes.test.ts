import { expect, test } from "bun:test";
import { routeAuthz } from "./route-guards.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps } from "./test-deps/index.ts";

const PUBLIC_ROUTES = [
  "GET /.well-known/oauth-authorization-server/api/auth",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/mcp",
  "GET /api/auth/oauth2/authorize",
  "GET /auth/oauth-client-metadata",
  "GET /auth/service-did-document",
  "GET /communities",
  "GET /communities/:actor",
  "GET /communities/:actor/join-form",
  "GET /communities/:actor/tabs/public",
  "GET /communities/handle-domain",
  "GET /discoverable-profiles",
  "GET /health",
  "GET /official-accounts",
  "GET /search/people",
  "GET /users/:actor/avatar",
  "GET /users/:actor/images/:rkey/:cid",
  "GET /users/:actor/profile",
  "POST /api/auth/oauth2/revoke",
  "POST /api/auth/oauth2/token",
  "POST /auth/sign-in/atproto",
  "POST /auth/sign-in/atproto/callback",
  "POST /auth/sign-up/atproto",
  "POST /chat-door/blocks",
  "POST /chat-door/contacts",
  "POST /chat-door/devices/end",
  "POST /chat-door/media/delete",
  "POST /chat-door/names",
  "POST /chat-door/passkeys",
  "POST /chat-door/passkeys/verify",
  "POST /chat-door/reports",
  "POST /chat-door/setup",
  "POST /chat-door/space-copies",
  "POST /chat-door/space-copies/read",
  "POST /chat-door/space-copies/status",
  "POST /internal/plugin-worker/session",
  "POST /mcp",
  "POST /visitor-reports",
  "POST /xrpc/com.atproto.space.confirmRegistration",
  "POST /xrpc/com.atproto.space.notifySpaceUpdate",
];

test("every_public_route_is_on_the_reviewed_list", () => {
  const declared = Object.entries(routeAuthz(internalApi(testDeps())))
    .filter(([, access]) => access === "public")
    .map(([route]) => route)
    .sort();
  expect(declared).toEqual(PUBLIC_ROUTES);
});
