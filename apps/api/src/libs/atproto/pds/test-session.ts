// Members' sessions for the tests of what may still be written (write-lease.test.ts, wiring/graph-job.integration.test.ts,
// wiring/locks.integration.test.ts): one without the OAuth library, and one with it whose credentials run out between a
// look and the write that follows it, over a stand-in for the PDS and its authorization server.
import { spaceAnswer } from "../test-space-rules.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { writeCheckedFetch } from "../write-check.ts";
import { createOAuthClient, type SavedSession, type SavedState } from "../oauth/oauth-client.ts";
import { SCOPE } from "../oauth/scopes.ts";
import { did, identity, PDS, signingKeyset, standInServer } from "../oauth/test-oauth-server.ts";
import { createPdsCall } from "./pds-call.ts";

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const over = <V>(map: Map<string, V>) => ({
  get: (key: string) => Promise.resolve(map.get(key)),
  set: (key: string, value: V) => Promise.resolve(void map.set(key, value)),
  del: (key: string) => Promise.resolve(void map.delete(key)),
});

/** What a session sends with, straight to `pds` through the check our OAuth client's fetch makes. */
export const sessionOver = (pds: (at: URL, init: RequestInit) => Promise<Response>) => ({
  fetchHandler: (path: string, init: RequestInit) => {
    const at = new URL(path, "https://pds.example");
    return writeCheckedFetch(() => pds(at, init))(at, init);
  },
});

/**
 * `did`, signed in, whose access token expires with the answer to a look at the rules of their space of `type`. The renewal stops
 * once the refresh token is spent, `reached`, until `release` lets the server answer.
 */
export async function renewingPds(type: string) {
  const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const server = standInServer();
  server.refreshed = () => {
    reached.resolve();
    return go.promise;
  };
  const sets = new Map<string, SavedSession>();
  const writes: string[] = [];
  const answer = (request: Request): Response | Promise<Response> => {
    const { pathname, searchParams } = new URL(request.url);
    if (!pathname.startsWith("/xrpc/")) return server.answer(request);
    if (request.method === "POST") writes.push(pathname.slice("/xrpc/".length));
    if (searchParams.get("spaceType") === type)
      return Response.json({ spaces: [{ space: `at:space/${did}/${type}/self` }] });
    // The last read before a write.
    if (!pathname.endsWith("getSpace")) return Response.json({});
    const set = sets.get(did);
    if (set === undefined) throw new Error("no credentials are stored");
    sets.set(did, { ...set, tokenSet: { ...set.tokenSet, expires_at: new Date(0).toISOString() } });
    return spaceAnswer(searchParams.get("space"));
  };
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    stateStore: over(new Map<string, SavedState>()),
    sessionStore: over(sets),
    requestLock: async (_name, work) => work(),
    fetch: async (input, init) => answer(new Request(input as string, init)),
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
    log: silent,
  });
  await client.authorize(PDS, { scope: SCOPE });
  await client.callback(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  const { pdsCall } = createPdsCall({
    client,
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(void sets.delete(did)),
    tokenSetRemains: () => Promise.resolve(sets.has(did)),
    log: silent,
  });
  return {
    pdsCall,
    writes,
    reached: reached.promise,
    release: go.resolve,
    /** The refresh token stored now. */
    refreshToken: () => sets.get(did)?.tokenSet.refresh_token,
  };
}
