// What the chat door's certificate reaches on its own. Web and the door hold certificates from one CA and the API cannot
// tell which one a caller showed (docs/trust-boundaries.md), so the certificate must open nothing private: every route is
// called over real mutual TLS with it and no session or signed envelope, and the ports each route then reached are
// compared with what is written here. A new route without a session fails until it is written down.
import { afterAll, expect, test } from "bun:test";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { testPki } from "@unset-sh/server-kit/test-pki";
import { createDoorAskReader } from "../libs/chat-server/index.ts";
import { createChat } from "../modules/chat/service.ts";
import { routeAuthz } from "../shared/http/route-guards.ts";
import { createLogger } from "../shared/log/index.ts";
import { createServer, serverTls } from "../serve.ts";
import { testDeps } from "./test-deps/index.ts";
import { NONCE } from "./test-deps/requests.ts";
import { sampleOf } from "./test-deps/route-samples.ts";
import { unused } from "./test-deps/unused.ts";

const ACTOR = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

/**
 * What each route open to visitors asks for, with the texts it passes on. A `nobody` is the viewer: these answer as they
 * answer any visitor. Every operation here fails the request, so a route's later questions are not listed.
 */
const AS_A_VISITOR: Readonly<Record<string, readonly string[]>> = {
  "GET /health": ["probes.db.ready", "probes.authDatabase.ready", "probes.valkey.ready"],
  "GET /official-accounts": [],
  "GET /auth/oauth-client-metadata": ["oauthClientMetadata"],
  "GET /auth/service-did-document": ["serviceDidDocument"],
  // A sign-in starts here, and ends only with the code the member's own PDS gave and the nonce of their browser.
  "POST /auth/sign-in/atproto": [`sessions.start alice.example.com ${NONCE} nobody`],
  "POST /auth/sign-up/atproto": [`sessions.create ${NONCE}`],
  "POST /auth/sign-in/atproto/end": [`sessions.endSignIns ${NONCE} nobody`],
  "POST /auth/sign-in/atproto/callback": [`sessions.complete code=x&state=y ${NONCE} test nobody nobody`],
  "GET /users/:actor/profile": ["sessions.current", `publicProfiles.read ${ACTOR} nobody`],
  "GET /discoverable-profiles": ["discoverability.listed ai-search"],
  "GET /users/:actor/images/:rkey/:cid": [
    `pictureServers.mayAsk ${ACTOR}`,
    "sessions.current",
    `publicProfiles.read ${ACTOR}`,
  ],
  "GET /users/:actor/avatar": [
    `pictureServers.mayAsk ${ACTOR}`,
    `narrowings.of ${ACTOR}`,
    `libraryImages.readAvatar ${ACTOR} nobody`,
  ],
  "GET /search/people": ["sessions.current", "searchPeople nobody updated"],
  "POST /visitor-reports": ["serviceReports"],
  "GET /communities/handle-domain": ["found.handleDomain"],
  "GET /communities": ["listedCommunities"],
  "GET /communities/:actor": [`communities ${ACTOR}`],
  "GET /communities/:actor/join-form": [`communities ${ACTOR}`],
  "GET /communities/:actor/tabs/public": [`communities ${ACTOR}`],
  // The authorization server and the MCP endpoint check their own tokens.
  "GET /.well-known/oauth-authorization-server/api/auth": ["agents.oauth"],
  "GET /.well-known/oauth-protected-resource/mcp": ["agents.oauth"],
  "GET /.well-known/oauth-protected-resource": ["agents.oauth"],
  "GET /api/auth/oauth2/authorize": ["agents.oauth"],
  "POST /api/auth/oauth2/token": ["agents.oauth"],
  "POST /api/auth/oauth2/revoke": ["agents.oauth"],
  "POST /mcp": ["agents.mcp"],
  // Each checks its own signed token first, and the sample's is none.
  "POST /xrpc/com.atproto.space.confirmRegistration": [],
  "POST /xrpc/com.atproto.space.notifySpaceUpdate": [],
};

const { pem, ca, leaf, remove } = testPki("door-certificate-");
ca("server-ca");
ca("client-ca");
leaf("backend", "server-ca", "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n");
leaf("door", "client-ca", "extendedKeyUsage=clientAuth\n");

let reached: string[] = [];

/** `value` with every operation in it noting its name and plain arguments when called. */
function noting(value: unknown, name = ""): unknown {
  if (typeof value === "function") {
    return new Proxy(value, {
      apply(operation, self, args: unknown[]) {
        const told = args.filter((arg) => arg === null || arg === undefined || typeof arg === "string");
        reached.push([name, ...told.map((arg) => arg ?? "nobody")].join(" "));
        return Reflect.apply(operation, self, args) as unknown;
      },
      get(operation, key) {
        const part: unknown = Reflect.get(operation, key);
        return Object.hasOwn(operation, key) && typeof part === "function"
          ? noting(part, `${name}.${String(key)}`)
          : part;
      },
    });
  }
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => [key, noting(part, name === "" ? key : `${name}.${key}`)]),
  );
}

/** An operation behind the envelope: calling it is what the test is there to catch. */
const none = (name: string) => () => {
  reached.push(`chat port ${name}`);
  return unused(name)();
};
const keys = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const stranger = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
/** The real chat rules with the door's real key: past the envelope, every port below fails the request. */
const chat = createChat({
  viewerOf: () => Promise.resolve(null),
  stepUp: none("stepUp"),
  accounts: {
    find: none("find"),
    draw: none("draw"),
    markReady: none("markReady"),
    close: none("close"),
    reopen: none("reopen"),
    readyLocalpart: none("readyLocalpart"),
    readyOwner: none("readyOwner"),
  },
  count: none("count"),
  deleteMedia: none("deleteMedia"),
  server: {
    endDevice: none("endDevice"),
    forceResetTicket: none("forceResetTicket"),
    deleteHistory: none("deleteHistory"),
    befriend: none("befriend"),
  },
  doorAsk: {
    read: createDoorAskReader({ keys: new Map([["door", keys.publicKey]]), burn: none("burn") }),
    liveSessions: none("liveSessions"),
  },
  doorPasskeys: { has: none("has"), set: none("set") },
  unsetPasskeys: none("unsetPasskeys"),
  setups: { read: none("setups"), report: none("report") },
});

const deps = testDeps({
  sessions: { current: () => Promise.resolve(null) },
  chat,
});
const quiet = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
const app = createServer(noting(deps) as typeof deps, quiet).listen({
  port: 0,
  hostname: "127.0.0.1",
  tls: serverTls({ cert: pem("backend.crt"), key: pem("backend.key"), clientCa: pem("client-ca.crt") }),
});

afterAll(async () => {
  await app.stop(true);
  remove();
});

/** The answer to a valid request to `route` from the door's certificate alone, and what it reached. */
async function asTheDoor(route: string, envelope?: string) {
  reached = [];
  const { path, init } = sampleOf(route);
  const response = await fetch(`https://localhost:${app.server?.port}${path}`, {
    ...init,
    ...(envelope === undefined ? {} : { body: JSON.stringify({ ...JSON.parse(String(init.body)), envelope }) }),
    headers: { ...init.headers, "user-agent": "test" },
    redirect: "manual",
    tls: { ca: pem("server-ca.crt"), cert: pem("door.crt"), key: pem("door.key") },
  });
  const body = await response.text();
  const code = /"code":"([^"]+)"/.exec(body)?.[1];
  return { route, status: response.status, code, reached };
}

const routes = Object.entries(routeAuthz(app)).filter(([route]) => !route.startsWith("GET /openapi"));

test("a route that asks for a session answers no_session and reaches nothing else", async () => {
  const asking = routes.filter(([, access]) => access !== "public");
  expect(asking.length).toBeGreaterThan(100);
  for (const [route] of asking) {
    expect(await asTheDoor(route)).toEqual({ route, status: 401, code: "no_session", reached: ["sessions.current"] });
  }
});

test("a route of the door's own refuses an envelope another key signed, and asks nothing", async () => {
  const own = routes.filter(([route]) => route.startsWith("POST /chat-door/"));
  expect(own.length).toBeGreaterThan(0);
  const envelope = await signEnvelope(stranger.privateKey, "door", {
    aud: "api",
    jti: "j".repeat(32),
    exp: Math.floor(Date.now() / 1000) + 30,
    viewer: ACTOR,
  });
  for (const [route] of own) {
    for (const shown of [undefined, envelope]) {
      const { status, code, reached: asked } = await asTheDoor(route, shown);
      const refusal = route === "POST /chat-door/passkeys/verify" ? "passkey_refused" : "door_refused";
      expect({ route, status, code }).toEqual({ route, status: 401, code: refusal });
      expect(asked.filter((name) => name.startsWith("chat port"))).toEqual([]);
    }
  }
});

test("every other route without a session answers the door as it answers any visitor", async () => {
  const open = routes.filter(([route, access]) => access === "public" && !route.startsWith("POST /chat-door/"));
  const found: Record<string, readonly string[]> = {};
  for (const [route] of open) found[route] = (await asTheDoor(route)).reached;
  expect(found).toEqual(AS_A_VISITOR);
});
