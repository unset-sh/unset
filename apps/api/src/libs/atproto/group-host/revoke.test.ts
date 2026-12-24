// Revoking a community grant at its server, through the real OAuth client: what is sent, and what each answer means.
import { describe, expect, test } from "bun:test";
import { type SavedSession, createOAuthClient } from "../oauth/oauth-client.ts";
import { dpopJwk, identity, PDS, signingKeyset, standInServer } from "../oauth/test-oauth-server.ts";
import { createGrantRevocation, type EndedGrant, endedGrantOf } from "./revoke.ts";

const grant: EndedGrant = {
  iss: PDS,
  token: "rt-1-0",
  authMethod: { method: "private_key_jwt", kid: "held" },
  dpopJwk,
};
const none = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
const log = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };

/** Revokes `given` at a server that answers a revocation with `answer`, and tells what it was asked. */
async function revokeAt(
  answer: (request: Request) => Promise<Response>,
  given = grant,
  signal = AbortSignal.timeout(5_000),
) {
  const server = standInServer();
  const asked: Request[] = [];
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    stateStore: none,
    sessionStore: none,
    requestLock: async (_name, work) => work(),
    fetch: async (input, init) => {
      const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      if (!request.url.endsWith("/oauth/revoke")) return server.answer(request);
      asked.push(request.clone());
      return answer(request);
    },
    identityResolver: identity.oauth,
    knownPds: () => undefined,
    log,
  });
  return { result: await createGrantRevocation(client)(given, signal), asked };
}
const problem =
  (status: number, error: string, headers: Record<string, string> = {}) =>
  async () =>
    Response.json({ error }, { status, headers });

test("keeps the refresh token of a grant when it has one, else the access token, and nothing about anyone", () => {
  const saved = (refresh?: string) =>
    ({
      authMethod: grant.authMethod,
      dpopJwk: grant.dpopJwk,
      tokenSet: { iss: PDS, sub: "did:plc:x", aud: PDS, scope: "atproto", access_token: "at", refresh_token: refresh },
    }) as unknown as SavedSession;
  expect(endedGrantOf(saved("rt"))).toEqual({ ...grant, token: "rt" });
  expect(endedGrantOf(saved())).toEqual({ ...grant, token: "at" });
});

test("sends the token with proof of its key, and an empty 200 is a revocation", async () => {
  const { result, asked } = await revokeAt(async () => new Response(null, { status: 200 }));
  expect(result).toEqual({ outcome: "revoked" });
  expect(asked).toHaveLength(1);
  expect(new URLSearchParams(await asked[0]?.text()).get("token")).toBe("rt-1-0");
  expect(asked[0]?.headers.get("dpop")).toBeString();
});

describe("an answer other than 200", () => {
  test.each<[string, () => Promise<Response>, "refused" | "later"]>([
    ["refuses for good", problem(400, "invalid_request"), "refused"],
    ["does not know unset for now", problem(401, "invalid_client"), "later"],
    ["has too many requests", problem(429, "slow_down"), "later"],
    ["is broken", problem(503, "server_error"), "later"],
    ["is no OAuth answer", async () => new Response("<html>", { status: 502 }), "later"],
    ["fails to connect", () => Promise.reject(new TypeError("connection refused")), "later"],
  ])("from a server that %s", async (_what, answer, outcome) => {
    expect((await revokeAt(answer)).result).toEqual({ outcome });
  });

  test("names when to come back", async () => {
    const { result } = await revokeAt(problem(429, "slow_down", { "retry-after": "7200" }));
    if (result.outcome !== "later") throw new Error(result.outcome);
    expect((result.notBefore?.getTime() ?? 0) - Date.now()).toBeWithin(7_100_000, 7_200_001);
    const date = await revokeAt(problem(503, "server_error", { "retry-after": "Fri, 01 Jan 2027 00:00:00 GMT" }));
    expect(date.result).toEqual({ outcome: "later", notBefore: new Date("2027-01-01T00:00:00Z") });
  });
});

test("a server that never answers is tried later", async () => {
  const silent = () => new Promise<Response>(() => undefined);
  expect((await revokeAt(silent, grant, AbortSignal.timeout(50))).result).toEqual({ outcome: "later" });
});

test("a grant made with a key of unset's that is gone can't be revoked", async () => {
  const gone: EndedGrant = { ...grant, authMethod: { method: "private_key_jwt", kid: "gone" } };
  const { result, asked } = await revokeAt(async () => new Response(null, { status: 200 }), gone);
  expect(result).toEqual({ outcome: "refused" });
  expect(asked).toEqual([]);
});
