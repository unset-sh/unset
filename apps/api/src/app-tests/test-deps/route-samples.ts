// One request per route that passes the route's own schema, so a test that walks the route list reaches what the route
// asks of its caller. A route that takes a body and has none here answers 422 there.
import { NONCE, PICTURE, requestBody } from "./requests.ts";

const BODIES: Record<string, unknown> = {
  "POST /auth/sign-in/atproto": { handle: "alice.example.com", nonce: NONCE },
  "POST /auth/sign-in/atproto/end": { nonce: NONCE },
  "POST /auth/sign-up/atproto": { nonce: NONCE },
  "POST /me/reconnect": { nonce: NONCE },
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
    request: "id:3lzy2ji4nxx2k",
    answer: "approved",
  },
  "POST /reports": {
    subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
    reason: "spam",
  },
  "POST /me/link-previews": { uri: "https://news.example/a" },
  "POST /me/bookmarks": {
    subject: "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.actor.page/self",
    key: "3lzy2ji4nxx2k",
  },
  "POST /me/bookmarks/removals": { records: [{ key: "3lzy2ji4nxx2k", version: "bafyreicid" }] },
  "POST /visitor-reports": { subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", reason: "spam" },
  "POST /communities": { name: "riders", displayName: "Riders" },
  "PUT /me/discoverability": { searchEngines: true, aiSearch: false },
  "PUT /me/plugins/:name": { operations: [], author: "did:web:unset.sh" },
  "PUT /me/plugins/:name/settings": { version: "1", values: {} },
  "POST /me/plugins/:name/invoke": { input: null, opened: "1/p.0" },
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
  // Refusing, which every member may (modules/agents/index.test.ts has allowing).
  "POST /me/agent-consents": { oauth_query: "client_id=x", accept: false },
};

const PARAMS: readonly (readonly [string, string])[] = [
  [":actor", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"],
  [":did", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"],
  [":kind", "follow"],
  [":id", "01"],
  [":rkey", "3jzfcijpj2z2i"],
  [":file", "bafyfile"],
  [":name", "hello"],
  [":key", "a".repeat(32)],
  [":tab", "members"],
  [":cid", "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm"],
];

const QUERIES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "GET /search/web": { q: "x" },
  "GET /search/media": { path: `/image?url=https://example.com/a&h=${"a".repeat(64)}` },
  "GET /discoverable-profiles": { for: "ai-search" },
  "GET /me/agent-requests": { oauth_query: "client_id=x" },
  "DELETE /me/account/deletion-request": { id: "2026-12-01T00:00:00.000Z 00000000-0000-4000-8000-000000000001" },
};

/** The other body of a route that takes one of two, each with a call of its own behind it. */
const OTHER_BODIES: Record<string, unknown> = {
  "POST /me/notifications/dismissals": { upTo: "00000000-0000-4000-8000-000000000001" },
};

/** The path with its query, and the request options, of a valid request to `route` ("METHOD /path"). */
export function sampleOf(route: string, body = BODIES[route]) {
  const [method = "", template = ""] = route.split(" ");
  const path = PARAMS.reduce((at, [name, value]) => at.replace(name, value), template);
  const query = QUERIES[route];
  return {
    path: query === undefined ? path : `${path}?${new URLSearchParams(query).toString()}`,
    init: { method, ...requestBody(body) },
  };
}

/** A valid request to `route` for each body it takes. */
export const samplesOf = (route: string) => [
  sampleOf(route),
  ...(route in OTHER_BODIES ? [sampleOf(route, OTHER_BODIES[route])] : []),
];
