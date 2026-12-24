// A member signed in through the PDS's own endpoints with a grant for what the test says, for the checks that need to
// know what such a grant may do (space-grant.check.ts). It holds no test of its own.
import { buildAtprotoLoopbackClientMetadata, OAuthClient } from "@atproto/oauth-client";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { agentOf, newAccount } from "./accounts.check.ts";
import { agree, issuer, toPds } from "./browser-sign-in.check.ts";
import { didDocument } from "./identity.fake.ts";
import { createOAuthClient, runtimeImplementation, type SavedSession, type SavedState } from "./oauth/oauth-client.ts";
import { SCOPE } from "./oauth/scopes.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import { createMemberRecordsCleanup, createSpaceCardRepo } from "./pds/space-repo.ts";

const REDIRECT = "http://127.0.0.1:8080/auth/callback";

const memory = <V>() => {
  const map = new Map<string, V>();
  return {
    map,
    get: (key: string) => Promise.resolve(map.get(key)),
    set: (key: string, value: V) => Promise.resolve(void map.set(key, value)),
    del: (key: string) => Promise.resolve(void map.delete(key)),
  };
};

/** A member signed in with a grant for `scope`, of which they left `allowed` in, and what the log heard. */
export async function signedIn(scope: string, allowed?: string) {
  let held: { method: string; reached: () => void; delivery: Promise<void> } | undefined;
  const statuses: number[] = [];
  /** The network under the OAuth client: it keeps the next write of a kind, its token already on it, until `deliver`. */
  const network = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (held === undefined || !url.includes(`/xrpc/com.atproto.space.${held.method}`)) return toPds(input, init);
    const here = held;
    held = undefined;
    here.reached();
    await here.delivery;
    const late = await toPds(input, init);
    statuses.push(late.status);
    return late;
  };
  const account = await newAccount();
  const { did } = account;
  const [stateStore, sessionStore] = [memory<SavedState>(), memory<SavedSession>()];
  const logged: string[] = [];
  const note = (event: string) => void logged.push(event);
  const log: Logger = { info: note, warn: note, error: note, logError: () => undefined };
  const requestLock = async <T>(_name: string, work: () => T | PromiseLike<T>) => work();
  const { handle } = account;
  const identityResolver = {
    resolve: () => Promise.resolve({ did, handle, didDoc: didDocument(did, issuer, [handle]) } as never),
  };
  const ours = await createOAuthClient({
    redirectUri: REDIRECT,
    stateStore,
    sessionStore,
    requestLock,
    fetch: network,
    identityResolver,
    knownPds: () => undefined,
    log,
  });
  // An older image is the same client with the scope it asked for: a loopback client's id carries its scope.
  const libraryStore = <V>() => memory<V>() as never;
  const client =
    scope === SCOPE
      ? ours.client
      : new OAuthClient({
          responseMode: "query",
          clientMetadata: buildAtprotoLoopbackClientMetadata({ scope, redirect_uris: [REDIRECT] }),
          stateStore: libraryStore(),
          sessionStore: libraryStore(),
          runtimeImplementation: runtimeImplementation(requestLock),
          fetch: Object.assign(network, { preconnect: () => undefined }),
          identityResolver,
          allowHttp: false,
        });
  const answer = await agree(account, await client.authorize(did, { scope }), allowed);
  const { session } = await client.callback(answer);

  const { pdsCall } = createPdsCall({
    client,
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log,
  });
  const space = (type: Parameters<typeof createSpaceCardRepo>[1]) => createSpaceCardRepo(pdsCall, type);
  return {
    did,
    pdsCall,
    session,
    granted: (await session.getTokenInfo(false)).scope,
    logged,
    statuses,
    space,
    cleanUp: () => createMemberRecordsCleanup(pdsCall)(did),
    revoke: () => client.revoke(did),
    hold(method: "applyWrites" | "putRecord" = "applyWrites") {
      const [reached, delivery] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { method, reached: reached.resolve, delivery: delivery.promise };
      return { sent: reached.promise, deliver: () => delivery.resolve() };
    },
  };
}

/** What the member's repo in `space` holds, read with their password, which may read everything of theirs. */
export async function recordsIn(did: Did, space: string): Promise<string[]> {
  const query = new URLSearchParams({ space, repo: did, limit: "100" });
  const answer = await agentOf(did).fetchHandler(`/xrpc/com.atproto.space.listRecords?${query.toString()}`, {
    method: "GET",
  });
  const body = (await answer.json()) as { records?: { collection: string; rkey: string }[]; error?: string };
  if (body.error === "RepoNotFound") return [];
  if (body.records === undefined) throw new Error(body.error);
  return body.records.map(({ collection, rkey }) => `${collection}/${rkey}`).sort();
}
