// An agent's whole path through the real authorization server on a migrated database: authorize with the member's
// session, consent, the token exchange with PKCE, then the MCP server. It proves the boundaries: no token, a forged or
// tampered token, a token without the tool's scope, a member who is gone, and another member's data out of reach.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { makeSignature } from "better-auth/crypto";
import type { Did } from "../../shared/identity/index.ts";
import { DEFAULT_STYLE } from "../../shared/documents/style.ts";
import { AGENT_CALLS_PER_HOUR, type AgentBudget, type AgentsPort } from "../../modules/agents/contracts.ts";
import { agentTools } from "../../modules/agents/tools.ts";
import type { PublicProfilesPort } from "../../modules/profile/contracts.ts";
import { createLogger } from "../../shared/log/index.ts";
import { browserKey, type Grant } from "../atproto/oauth/grant.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { deletionStartsFirst } from "../postgres/test-locks.ts";
import { createLocalAgentBudget } from "../valkey/agent-budget.ts";
import { createAgents, createAgentTokenSweep, createAuth, createAuthDatabase } from "./index.ts";
import { silent } from "../postgres/test-log.ts";

const logged: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => void logged.push(line),
});
const WEB = "http://127.0.0.1:5173";
const SECRET = "s".repeat(48);
const REDIRECT = "http://127.0.0.1:9999/callback";
const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

let postgres: TestPostgres;
let database: string;
let closeAuth: () => Promise<void>;
let agentsOnClosedDatabase: AgentsPort;
let signJwt: (payload: Record<string, unknown>) => Promise<string>;
let agents: AgentsPort;
let clientId: string;
let sweep: () => Promise<number>;
let newClient: (name: string, session: string, redirect?: string) => Promise<string>;
let budget: AgentBudget = createLocalAgentBudget(AGENT_CALLS_PER_HOUR);
const read: Did[] = [];
const lookedUp: string[] = [];
const inactive = new Set<Did>();
const active = async (did: Did) => !inactive.has(did);
const admin = (sql: string) => postgres.sql(database, sql);

/** What the fake network answers: A's page is public with one public card, B's has a secret name. */
let visibility: "public" | "signed-in" = "public";
const publicProfiles: Pick<PublicProfilesPort, "read"> = {
  async read(actor) {
    read.push(actor as Did);
    const did = actor as Did;
    return {
      ok: true,
      profile: { did, handle: did === A ? "a.test" : "b.test", displayName: did === A ? "Amara" : "Bram secret" },
      cards: [{ kind: "text", text: "hello", sourceUri: `at://${did}/sh.unset.card.text/3jzfcijpj2z2a` }],
      visibility,
      style: DEFAULT_STYLE,
    };
  },
};

async function member(did: Did, name: string): Promise<string> {
  const email = createHash("sha256").update(did).digest("hex");
  await admin(
    `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('${name}', '${email}@did.invalid', false)`,
  );
  await admin(`INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
    SELECT '${did}', 'atproto', id, now() FROM auth."user" WHERE name = '${name}'`);
  await admin(
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
  );
  const token = `token-${name}`;
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did, arrived)
    SELECT now() + interval '1 day', '${token}', now(), id, '${did}', true FROM auth."user" WHERE name = '${name}'`);
  return `${token}.${await makeSignature(token, SECRET)}`;
}

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

type Tokens = { readonly access_token: string; readonly refresh_token?: string };

const askForToken = (body: Record<string, string>, resource = `${WEB}/mcp`) =>
  agents.oauth(
    new Request("http://backend/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...body, ...(resource !== "" && { resource }) }),
    }),
  );

const connect = async (session: string, scope: string, client = clientId): Promise<string> =>
  (await connectForTokens(session, scope, client)).access_token;

/** Runs authorize, consent and the token exchange as `session`'s member, asking `client` for `scope`. */
async function connectForTokens(session: string, scope: string, client: string, resource?: string): Promise<Tokens> {
  const token = await (await approve(session, scope, client, resource))();
  expect(token.status).toBe(200);
  return (await token.json()) as Tokens;
}

/** An agent's request for `scope`, as the member's browser follows it. */
function authorizeUrl(scope: string, client: string, challenge: string, resource?: string): URL {
  const authorize = new URL("http://backend/api/auth/oauth2/authorize");
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: client,
    redirect_uri: REDIRECT,
    scope,
    state: "st",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(resource !== "" && { resource: `${WEB}/mcp` }),
  })) {
    authorize.searchParams.set(name, value);
  }
  return authorize;
}

/** Runs authorize and consent, and answers the token exchange still to be made. */
async function approve(session: string, scope: string, client: string, resource?: string) {
  const { verifier, challenge } = pkce();
  const authorize = authorizeUrl(scope, client, challenge, resource);
  const headers = new Headers({ authorization: `Bearer ${session}` });
  const sent = await agents.oauth(new Request(authorize.href, { headers, redirect: "manual" }));
  expect(sent.status).toBe(302);
  let back = new URL(sent.headers.get("location") ?? "", WEB);
  // A member asked before goes straight back to the agent; otherwise web's consent page asks them.
  if (back.pathname === "/connect") {
    const query = back.search.slice(1);
    // A request for no agent scope is refused at the page, so only the consent endpoint is reached for it here.
    if (scope !== "offline_access") {
      expect(await agents.describe(headers, query)).toMatchObject({
        ok: true,
        request: { client: { id: client }, returnTo: REDIRECT },
      });
    }
    const answered = await agents.consent(headers, query, true);
    if (!answered.ok) throw new Error("consent refused");
    back = new URL(answered.url);
  }
  expect(back.origin + back.pathname).toBe(REDIRECT);
  const code = back.searchParams.get("code") ?? "";
  const grant = { grant_type: "authorization_code", code, redirect_uri: REDIRECT };
  return () => askForToken({ ...grant, client_id: client, code_verifier: verifier }, resource);
}

let rpcId = 0;
/** One JSON-RPC call to the MCP server, 2025-era, as most MCP clients still send it. */
type RpcBody = {
  readonly result?: {
    readonly tools?: readonly { readonly name: string }[];
    readonly isError?: boolean;
    readonly structuredContent?: unknown;
  };
  readonly error?: { readonly message?: string };
} | null;

async function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const response = await agents.mcp(
    new Request("http://backend/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    }),
  );
  const text = await response.text();
  const data = text.startsWith("{")
    ? text
    : (text.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice(6);
  return {
    status: response.status,
    headers: response.headers,
    body: data === "" ? null : (JSON.parse(data) as RpcBody),
  };
}

let sessionA: string;
let sessionB: string;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  closeAuth = authDatabase.close;
  sweep = createAgentTokenSweep(authDatabase);
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret(SECRET),
    webOrigin: WEB,
    grant: {} as Grant,
    erase: async () => undefined,
    returned: async () => undefined,
    deleting: async () => false,
    clientMetadataFetch: async (input) => {
      lookedUp.push(input instanceof Request ? input.url : String(input));
      return new Response(null, { status: 404 });
    },
    log,
  });
  signJwt = async (payload) => (await auth.api.signJWT({ body: { payload } })).token;
  agents = createAgents({
    auth,
    database: authDatabase,
    webOrigin: WEB,
    tools: agentTools({ publicProfiles }),
    active,
    budget: (userId) => budget(userId),
    log,
  });
  const closedDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 1,
    connectTimeoutS: 5,
    log: silent,
  });
  await closedDatabase.close();
  agentsOnClosedDatabase = createAgents({
    auth,
    database: closedDatabase,
    webOrigin: WEB,
    tools: agentTools({ publicProfiles }),
    active,
    budget: (userId) => budget(userId),
    log,
  });
  sessionA = await member(A, "a");
  sessionB = await member(B, "b");
  newClient = async (name, session, redirect = REDIRECT) =>
    (
      await auth.api.adminCreateOAuthClient({
        headers: new Headers({ authorization: `Bearer ${session}` }),
        body: {
          redirect_uris: [redirect],
          client_name: name,
          application_type: "native",
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        },
      })
    ).client_id;
  clientId = await newClient("Test agent", sessionA);
});

afterAll(async () => {
  await closeAuth?.();
  await postgres?.stop();
});

describe("an agent the member allowed", () => {
  test("lists and runs profile_read, which reads the member's own public page and no one else's", async () => {
    const token = await connect(sessionA, "profile.read");
    const tools = await rpc(token, "tools/list");
    expect(tools.status).toBe(200);
    expect(tools.body?.result?.tools?.map((tool) => tool.name)).toEqual(["profile_read"]);
    read.length = 0;
    // A DID in the arguments changes nothing: the tool takes none, and reads for the token's member.
    const call = await rpc(token, "tools/call", { name: "profile_read", arguments: { did: B } });
    expect(call.body?.result?.isError).toBeFalsy();
    expect(call.body?.result?.structuredContent).toEqual({
      did: A,
      handle: "a.test",
      displayName: "Amara",
      cards: [{ kind: "text", text: "hello" }],
    });
    expect(read).toEqual([A]);
  });

  test("a page that is not public answers with no cards", async () => {
    const token = await connect(sessionA, "profile.read");
    visibility = "signed-in";
    try {
      const call = await rpc(token, "tools/call", { name: "profile_read", arguments: {} });
      expect(call.body?.result?.structuredContent).toMatchObject({ did: A, cards: [], restricted: true });
    } finally {
      visibility = "public";
    }
  });

  test("a token without the tool's scope sees no tool and cannot call it", async () => {
    const token = await connect(sessionB, "offline_access");
    const tools = await rpc(token, "tools/list");
    expect(tools.body?.result?.tools ?? []).toEqual([]);
    read.length = 0;
    const call = await rpc(token, "tools/call", { name: "profile_read", arguments: {} });
    expect(call.body?.error ?? call.body?.result?.isError).toBeTruthy();
    expect(read).toEqual([]);
  });
});

test("an agent gets no code from a session in a browser it was not made for", async () => {
  const [own, other] = ["A", "B"].map((letter) => `${letter.repeat(42)}Q`) as [string, string];
  // Allowed before, so a session that counts answers with a code at once.
  await connect(sessionA, "profile.read");
  const unused = async () => {
    await admin(`UPDATE auth."session" SET arrived = false, browser = '${browserKey(own)}' WHERE token = 'token-a';
      DELETE FROM auth.verification WHERE identifier = '${browserKey(own)}';
      INSERT INTO auth.verification (identifier, value, "expiresAt")
        SELECT '${browserKey(own)}', json_build_object('session', id), now() + interval '1 hour'
          FROM auth."session" WHERE token = 'token-a'`);
  };
  const answeredWith = async (nonce: string | undefined) => {
    const headers = { authorization: `Bearer ${sessionA}`, ...(nonce !== undefined && { "browser-nonce": nonce }) };
    const { href } = authorizeUrl("profile.read", clientId, pkce().challenge);
    const sent = await agents.oauth(new Request(href, { headers, redirect: "manual" }));
    return new URL(sent.headers.get("location") ?? "", WEB).searchParams.has("code");
  };
  await unused();
  expect(await answeredWith(undefined)).toBe(false);
  expect(await answeredWith(own)).toBe(true);
  await unused();
  expect(await answeredWith(other)).toBe(false);
  // That ended the session; the tests after this one have it back.
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did, arrived)
    SELECT now() + interval '1 day', 'token-a', now(), id, '${A}', true FROM auth."user" WHERE name = 'a'`);
});

describe("the MCP server refuses", () => {
  test("a request with no token, pointing at the resource metadata", async () => {
    const answer = await rpc(null, "tools/list");
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toContain(
      `resource_metadata="${WEB}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  test("a tampered token and one signed by someone else", async () => {
    const token = await connect(sessionA, "profile.read");
    const [header, payload] = token.split(".") as [string, string, string];
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
    const swapped = Buffer.from(JSON.stringify({ ...claims, sub: "00000000-0000-4000-8000-000000000000" })).toString(
      "base64url",
    );
    expect((await rpc(`${header}.${swapped}.${token.split(".")[2]}`, "tools/list")).status).toBe(401);
    const forged = `${header}.${payload}.${Buffer.from("not a signature").toString("base64url")}`;
    expect((await rpc(forged, "tools/list")).status).toBe(401);
  });

  test("a token signed by our key but for another resource or issuer", async () => {
    const token = await connect(sessionA, "profile.read");
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as Record<
      string,
      unknown
    >;
    const { exp, iat, ...kept } = claims;
    expect(exp).toBeNumber();
    expect(iat).toBeNumber();
    const fresh = { ...kept, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 };
    expect((await rpc(await signJwt(fresh), "tools/list")).status).toBe(200);
    expect((await rpc(await signJwt({ ...fresh, iat: fresh.iat - 3600 }), "tools/list")).status).toBe(401);
    const { iat: _, ...undated } = fresh;
    const noIat = await signJwt(undated);
    expect(
      (JSON.parse(Buffer.from(noIat.split(".")[1] ?? "", "base64url").toString()) as { iat?: number }).iat,
    ).toBeUndefined();
    expect((await rpc(noIat, "tools/list")).status).toBe(401);
    expect((await rpc(await signJwt({ ...fresh, aud: "https://elsewhere.test/mcp" }), "tools/list")).status).toBe(401);
    expect((await rpc(await signJwt({ ...fresh, iss: "https://elsewhere.test" }), "tools/list")).status).toBe(401);
  });

  test("a token whose member deleted their account", async () => {
    const session = await member("did:plc:cccccccccccccccccccccccc" as Did, "c");
    const token = await connect(session, "profile.read");
    await admin(`DELETE FROM auth."user" WHERE name = 'c'`);
    read.length = 0;
    const answer = await rpc(token, "tools/call", { name: "profile_read", arguments: {} });
    expect(answer.status).toBe(401);
    expect(read).toEqual([]);
  });
});

describe("an agent allowed as its member's deletion starts", () => {
  const SCOPE = "profile.read offline_access";
  const start = (did: Did) =>
    admin(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${did}', now(), 'deletion')`);
  /** How many consents and tokens the user named `name` has. */
  const accessOf = (name: string) =>
    admin(`SELECT count(*) FROM (
      SELECT "userId" FROM auth."oauthConsent" UNION ALL SELECT "userId" FROM auth."oauthRefreshToken"
      UNION ALL SELECT "userId" FROM auth."oauthAccessToken") held
      JOIN auth."user" u ON u.id = held."userId" WHERE u.name = '${name}'`);

  test("after it, gets no consent and no code", async () => {
    const did = "did:plc:222222222222222222222222" as Did;
    const session = await member(did, "p");
    const mine = await newClient("Late", session);
    const allowing = deletionStartsFirst(admin, { did, table: 'auth."oauthConsent"' }, () =>
      approve(session, SCOPE, mine).then(
        () => "allowed",
        (error: Error) => error.message,
      ),
    );
    expect(await allowing).toBe("consent refused");
    expect(await accessOf("p")).toBe("0");
  });

  test("before it, loses the consent, and its code gets no token that opens anything", async () => {
    const did = "did:plc:333333333333333333333333" as Did;
    const session = await member(did, "q");
    const exchanges = [
      await approve(session, SCOPE, await newClient("Early", session)),
      await approve(session, "profile.read", await newClient("Early, once", session)),
    ];
    await start(did);
    for (const exchange of exchanges) {
      const { access_token: token } = (await (await exchange()).json()) as Partial<Tokens>;
      if (token !== undefined) expect((await rpc(token, "tools/list")).status).toBe(401);
    }
    expect(await accessOf("q")).toBe("0");
  });

  test("with its tokens in hand, can neither use nor renew them", async () => {
    const did = "did:plc:444444444444444444444444" as Did;
    const session = await member(did, "r");
    const mine = await newClient("Held", session);
    const held = await connectForTokens(session, SCOPE, mine);
    await start(did);
    expect((await rpc(held.access_token, "tools/list")).status).toBe(401);
    const renewed = await askForToken({
      grant_type: "refresh_token",
      refresh_token: held.refresh_token ?? "",
      client_id: mine,
    });
    expect(renewed.status).toBe(400);
    expect(await accessOf("r")).toBe("0");
  });
});

// The rules every kind of agent connection keeps, stated against AgentsPort alone: it is listed to its member only, a
// disconnect cuts its next call, and its calls stop at the hourly budget.
describe("an agent connection", () => {
  const bearer = (session: string) => new Headers({ authorization: `Bearer ${session}` });

  test("spends one call for each message of a batch, and a batch past the budget runs nothing", async () => {
    const owner = await member("did:plc:batchbatchbatchbatchbatc" as Did, "batching");
    const token = await connect(owner, "profile.read", await newClient("Batch", owner));
    // Protocol 2025-03-26, which the library serves, has a server take batches.
    const send = async (calls: number) => {
      const one = { jsonrpc: "2.0", method: "tools/call", params: { name: "profile_read", arguments: {} } };
      const answer = await agents.mcp(
        new Request("http://backend/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-03-26",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(Array.from({ length: calls }, (_, id) => ({ ...one, id }))),
        }),
      );
      await answer.text();
      return answer.status;
    };
    budget = createLocalAgentBudget(5);
    read.length = 0;
    try {
      expect(await send(3)).toBe(200);
      expect(read).toHaveLength(3);
      expect(await send(3)).toBe(429);
      expect(read).toHaveLength(3);
    } finally {
      budget = createLocalAgentBudget(AGENT_CALLS_PER_HOUR);
    }
  });

  test("is refused while its member's account is inactive, and works again after", async () => {
    const did = "did:plc:pausedpausedpausedpaused" as Did;
    const owner = await member(did, "paused");
    const token = await connect(owner, "profile.read", await newClient("Paused", owner));
    inactive.add(did);
    try {
      expect((await rpc(token, "tools/list")).status).toBe(403);
    } finally {
      inactive.delete(did);
    }
    expect((await rpc(token, "tools/list")).status).toBe(200);
  });

  test("lists only the caller's agents, with name, scopes and last use", async () => {
    const owner = await member("did:plc:dddddddddddddddddddddddd" as Did, "d");
    const other = await member("did:plc:eeeeeeeeeeeeeeeeeeeeeeee" as Did, "e");
    const mine = await newClient("Mine", owner);
    const theirs = await newClient("Theirs", other);
    await connect(owner, "profile.read offline_access", mine);
    await connect(other, "profile.read", theirs);
    const listed = await agents.list(bearer(owner));
    if (!listed.ok) throw new Error("list refused");
    expect(listed.agents).toHaveLength(1);
    const [agent] = listed.agents;
    expect(agent).toMatchObject({ clientId: mine, name: "Mine" });
    expect([...(agent?.scopes ?? [])].sort()).toEqual(["offline_access", "profile.read"]);
    expect(Date.parse(agent?.lastUsedAt ?? "")).toBeGreaterThan(Date.now() - 60_000);
    expect(await agents.list(new Headers())).toEqual({
      ok: false,
      reason: "no_session",
    });
  });

  test("a disconnected agent's unexpired token is refused on its next call", async () => {
    const owner = await member("did:plc:iiiiiiiiiiiiiiiiiiiiiiii" as Did, "i");
    const mine = await newClient("Cut", owner);
    const token = await connect(owner, "profile.read", mine);
    expect((await rpc(token, "tools/list")).status).toBe(200);
    expect(await agents.disconnect(bearer(owner), mine)).toBe("ok");
    read.length = 0;
    const answer = await rpc(token, "tools/call", { name: "profile_read", arguments: {} });
    expect(answer.status).toBe(401);
    expect(answer.body?.error?.message).toBe("The member disconnected this agent.");
    expect(read).toEqual([]);
  });

  test("a token from before a disconnect stays refused after the agent connects again", async () => {
    const owner = await member("did:plc:nnnnnnnnnnnnnnnnnnnnnnnn" as Did, "n");
    const mine = await newClient("Back", owner);
    const before = await connect(owner, "profile.read", mine);
    expect(await agents.disconnect(bearer(owner), mine)).toBe("ok");
    await Bun.sleep(1_100);
    const after = await connect(owner, "profile.read", mine);
    expect((await rpc(before, "tools/list")).status).toBe(401);
    expect((await rpc(after, "tools/list")).status).toBe(200);
  });

  test("disconnecting another member's agent is not_found", async () => {
    const owner = await member("did:plc:ffffffffffffffffffffffff" as Did, "f");
    const other = await member("did:plc:gggggggggggggggggggggggg" as Did, "g");
    const mine = await newClient("Kept", owner);
    const token = await connect(owner, "profile.read", mine);
    expect(await agents.disconnect(bearer(other), mine)).toBe("not_found");
    expect(await agents.disconnect(new Headers(), mine)).toBe("no_session");
    expect((await rpc(token, "tools/list")).status).toBe(200);
    const listed = await agents.list(bearer(owner));
    expect(listed.ok && listed.agents.map((agent) => agent.clientId)).toEqual([mine]);
  });

  test("the budget's last call passes and the next answers 429 with Retry-After", async () => {
    const owner = await member("did:plc:kkkkkkkkkkkkkkkkkkkkkkkk" as Did, "k");
    const token = await connect(owner, "profile.read", await newClient("Busy", owner));
    budget = createLocalAgentBudget(2);
    try {
      expect((await rpc(token, "tools/list")).status).toBe(200);
      expect((await rpc(token, "tools/list")).status).toBe(200);
      const over = await rpc(token, "tools/list");
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeWithin(3590, 3601);
      expect(over.body?.error?.message).toBe("Your agents have used their calls for this hour.");
    } finally {
      budget = createLocalAgentBudget(AGENT_CALLS_PER_HOUR);
    }
  });

  test("all of a member's agents share one budget, and another member's have their own", async () => {
    const owner = await member("did:plc:sharedsharedsharedshared" as Did, "sharing");
    const other = await member("did:plc:apartapartapartapartapar" as Did, "apart");
    const first = await connect(owner, "profile.read", await newClient("First", owner));
    const second = await connect(owner, "profile.read", await newClient("Second", owner));
    const theirs = await connect(other, "profile.read", await newClient("Theirs apart", other));
    budget = createLocalAgentBudget(1);
    try {
      expect((await rpc(first, "tools/list")).status).toBe(200);
      expect((await rpc(second, "tools/list")).status).toBe(429);
      expect((await rpc(theirs, "tools/list")).status).toBe(200);
    } finally {
      budget = createLocalAgentBudget(AGENT_CALLS_PER_HOUR);
    }
  });

  test("a refused budget store answers 503 and logs", async () => {
    const owner = await member("did:plc:llllllllllllllllllllllll" as Did, "l");
    const token = await connect(owner, "profile.read", await newClient("Unchecked", owner));
    budget = async () => {
      throw new Error("valkey: connection refused");
    };
    logged.length = 0;
    read.length = 0;
    try {
      const answer = await rpc(token, "tools/call", { name: "profile_read", arguments: {} });
      expect(answer.status).toBe(503);
      expect(read).toEqual([]);
      expect(logged.some((line) => line.includes('"level":"error"'))).toBe(true);
    } finally {
      budget = createLocalAgentBudget(AGENT_CALLS_PER_HOUR);
    }
  });
});

describe("the consent behind a connection, as stored", () => {
  test("a consent with no creation time is neither listed nor accepted", async () => {
    const owner = await member("did:plc:oooooooooooooooooooooooo" as Did, "o");
    const mine = await newClient("Undated", owner);
    const token = await connect(owner, "profile.read", mine);
    await admin(`UPDATE auth."oauthConsent" SET "createdAt" = NULL WHERE "clientId" = '${mine}'`);
    expect(await agents.list(new Headers({ authorization: `Bearer ${owner}` }))).toEqual({ ok: true, agents: [] });
    expect((await rpc(token, "tools/list")).status).toBe(401);
  });

  test("the newest of two consent rows for one client decides, and the list shows it once", async () => {
    const owner = await member("did:plc:mmmmmmmmmmmmmmmmmmmmmmmm" as Did, "m");
    const mine = await newClient("Twice", owner);
    const token = await connect(owner, "profile.read", mine);
    await admin(`INSERT INTO auth."oauthConsent" ("clientId", "userId", scopes, "createdAt", "updatedAt")
      SELECT "clientId", "userId", '{offline_access}', now() + interval '1 minute', now() + interval '1 minute'
      FROM auth."oauthConsent" WHERE "clientId" = '${mine}'`);
    expect((await rpc(token, "tools/list")).status).toBe(401);
    const listed = await agents.list(new Headers({ authorization: `Bearer ${owner}` }));
    expect(listed.ok && listed.agents.map((agent) => [agent.clientId, agent.scopes])).toEqual([
      [mine, ["offline_access"]],
    ]);
  });

  test("a token whose scopes the member's consent no longer covers", async () => {
    const owner = await member("did:plc:jjjjjjjjjjjjjjjjjjjjjjjj" as Did, "j");
    const mine = await newClient("Narrowed", owner);
    const token = await connect(owner, "profile.read", mine);
    await admin(`UPDATE auth."oauthConsent" SET scopes = '{offline_access}' WHERE "clientId" = '${mine}'`);
    expect((await rpc(token, "tools/list")).status).toBe(401);
  });

  test("a disconnect leaves no consent or refresh token, and a second one is not_found", async () => {
    const owner = await member("did:plc:hhhhhhhhhhhhhhhhhhhhhhhh" as Did, "h");
    const owner_ = new Headers({ authorization: `Bearer ${owner}` });
    const mine = await newClient("Gone", owner);
    await connect(owner, "profile.read offline_access", mine);
    expect(await agents.disconnect(owner_, mine)).toBe("ok");
    expect(await agents.list(owner_)).toEqual({ ok: true, agents: [] });
    expect(await agents.disconnect(owner_, mine)).toBe("not_found");
    const left = await admin(
      `SELECT (SELECT count(*) FROM auth."oauthRefreshToken" WHERE "clientId" = '${mine}') +
              (SELECT count(*) FROM auth."oauthConsent" WHERE "clientId" = '${mine}')`,
    );
    expect(left).toBe("0");
  });
});

describe("a refresh while expired tokens are swept", () => {
  let session: string;
  let mine: string;
  beforeAll(async () => {
    session = await member("did:plc:rrrrrrrrrrrrrrrrrrrrrrrr" as Did, "refreshing");
    mine = await newClient("Refreshing", session);
  });
  const refreshed = (token = "", resource?: string) =>
    askForToken({ grant_type: "refresh_token", refresh_token: token, client_id: mine }, resource);
  /** Ages every token of this agent except the one in use, as an agent that has refreshed for weeks leaves them. */
  const ageOthers = () =>
    admin(`UPDATE auth."oauthAccessToken" SET "expiresAt" = now() - interval '1 second' WHERE "clientId" = '${mine}';
      UPDATE auth."oauthRefreshToken" SET "expiresAt" = now() - interval '1 second'
        WHERE "clientId" = '${mine}' AND revoked IS NOT NULL`);
  const count = (which: string) =>
    admin(`SELECT (SELECT count(*) FROM auth."oauthAccessToken" WHERE "clientId" = '${mine}' AND ${which})
      + (SELECT count(*) FROM auth."oauthRefreshToken" WHERE "clientId" = '${mine}' AND ${which})`);
  const expired = () => count(`"expiresAt" <= now()`);
  const valid = () => count(`"expiresAt" > now() AND revoked IS NULL`);

  // Without a resource an access token is a row that points at its refresh token; with one it is a JWT.
  test.each([
    ["stored", "", "2"],
    ["a JWT", undefined, "1"],
  ])("the agent keeps its new tokens, and only expired ones go: %s", async (_, resource, rows) => {
    await admin(`DELETE FROM auth."oauthRefreshToken" WHERE "clientId" = '${mine}'`);
    let tokens = await connectForTokens(session, "profile.read offline_access", mine, resource);
    let swept = 0;
    for (let round = 0; round < 20; round++) {
      await ageOthers();
      let refreshing = true;
      const sweeping = (async () => {
        while (refreshing) swept += await sweep();
      })();
      const answer = await refreshed(tokens.refresh_token, resource).finally(() => (refreshing = false));
      await sweeping;
      expect(answer.status).toBe(200);
      tokens = (await answer.json()) as Tokens;
      if (resource !== "") expect((await rpc(tokens.access_token, "tools/list")).status).toBe(200);
      expect(await valid()).toBe(rows);
    }
    expect(swept).toBeGreaterThan(0);
    await sweep();
    expect(await expired()).toBe("0");
  });

  test("one that expired is refused and leaves no token behind, whichever comes first", async () => {
    const { refresh_token } = await connectForTokens(session, "profile.read offline_access", mine);
    await admin(`UPDATE auth."oauthAccessToken" SET "expiresAt" = now() - interval '1 second' WHERE "clientId" = '${mine}';
      UPDATE auth."oauthRefreshToken" SET "expiresAt" = now() - interval '1 second' WHERE "clientId" = '${mine}'`);
    const [answer] = await Promise.all([refreshed(refresh_token), sweep()]);
    expect(answer.status).toBe(400);
    expect(await count("true")).toBe("0");
  });
});

describe("when the database cannot answer", () => {
  test("an MCP call is refused with 503 and logged, and the list fails rather than answering empty", async () => {
    const token = await connect(sessionA, "profile.read");
    logged.length = 0;
    read.length = 0;
    const response = await agentsOnClosedDatabase.mcp(
      new Request("http://backend/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(response.status).toBe(503);
    expect(read).toEqual([]);
    expect(logged.some((line) => line.includes('"level":"error"'))).toBe(true);
    const headers = new Headers({ authorization: `Bearer ${sessionA}` });
    await expect(agentsOnClosedDatabase.list(headers)).rejects.toThrow();
  });
});

describe("the authorization server", () => {
  test("describes no request that asks for no agent scope", async () => {
    const headers = new Headers({ authorization: `Bearer ${sessionA}` });
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, scope: "offline_access" });
    expect(await agents.describe(headers, query.toString())).toEqual({ ok: false, reason: "invalid_request" });
  });

  test("sends a browser with no session to /connect, and gives no code without consent", async () => {
    const { challenge } = pkce();
    const authorize = new URL("http://backend/api/auth/oauth2/authorize");
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      scope: "profile.read",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${WEB}/mcp`,
    }).toString();
    const sent = await agents.oauth(new Request(authorize.href, { redirect: "manual" }));
    expect(sent.status).toBe(302);
    expect(new URL(sent.headers.get("location") ?? "", WEB).pathname).toBe("/connect");
  });

  test("a refusal returns the browser to the agent with access_denied", async () => {
    const { challenge } = pkce();
    const authorize = new URL("http://backend/api/auth/oauth2/authorize");
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      scope: "profile.read",
      prompt: "consent",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${WEB}/mcp`,
    }).toString();
    const headers = new Headers({ authorization: `Bearer ${sessionA}` });
    const sent = await agents.oauth(new Request(authorize.href, { headers, redirect: "manual" }));
    const query = new URL(sent.headers.get("location") ?? "", WEB).search.slice(1);
    const answered = await agents.consent(headers, query, false);
    if (!answered.ok) throw new Error("refusal failed");
    expect(new URL(answered.url).searchParams.get("error")).toBe("access_denied");
  });

  test("records no answer, yes or no, for an agent the browser may not be sent back to", async () => {
    const headers = new Headers({ authorization: `Bearer ${sessionA}` });
    const signedFor = async (redirect: string) => {
      const authorize = new URL("http://backend/api/auth/oauth2/authorize");
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: await newClient("Another way back", sessionA, redirect),
        redirect_uri: redirect,
        scope: "profile.read",
        prompt: "consent",
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
        resource: `${WEB}/mcp`,
      }).toString();
      const sent = await agents.oauth(new Request(authorize.href, { headers, redirect: "manual" }));
      return new URL(sent.headers.get("location") ?? "", WEB).search.slice(1);
    };
    const refused = await signedFor("cursor://anysphere.cursor-mcp/oauth/callback");
    const allowed = await signedFor("com.example.app:/callback");
    for (const accept of [true, false]) {
      expect(await agents.consent(headers, refused, accept)).toEqual({ ok: false, reason: "invalid_request" });
      expect(await agents.consent(headers, allowed, accept)).toMatchObject({ ok: true });
    }
  });

  test("refuses a consent whose query was altered", async () => {
    const headers = new Headers({ authorization: `Bearer ${sessionA}` });
    const forged = new URLSearchParams({ client_id: clientId, scope: "profile.read", exp: "9999999999", sig: "x" });
    expect(await agents.consent(headers, forged.toString(), true)).toEqual({ ok: false, reason: "invalid_request" });
  });

  test("still looks up a new agent after as many made-up ones as web lets one address name in a minute", async () => {
    // Web's `agentClients` limit: 20 at once and 20 a minute (apps/web/src/lib/server/http/limits/policies.ts).
    const madeUp = Array.from({ length: 40 }, (_, i) => `https://made-up-${i}.example.com/client.json`);
    for (const client of [...madeUp, "https://real.example.org/client.json"]) {
      const authorize = new URL("http://backend/api/auth/oauth2/authorize");
      const { challenge } = pkce();
      authorize.search = String(
        new URLSearchParams({
          response_type: "code",
          client_id: client,
          redirect_uri: REDIRECT,
          scope: "profile.read",
          code_challenge: challenge,
          code_challenge_method: "S256",
        }),
      );
      await agents.oauth(new Request(authorize.href));
    }
    expect(lookedUp.at(-1)).toBe("https://real.example.org/client.json");
  });

  test("publishes the protected resource metadata for the MCP server", async () => {
    const answer = await agents.oauth(new Request("http://backend/.well-known/oauth-protected-resource/mcp"));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({
      resource: `${WEB}/mcp`,
      authorization_servers: [`${WEB}/api/auth`],
      scopes_supported: ["profile.read"],
    });
  });
});
