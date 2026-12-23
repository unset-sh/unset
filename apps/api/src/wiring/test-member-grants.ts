// An API process's grants for one member, for member-grants.integration.test.ts and the process it starts.
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { Secret } from "@unset-sh/server-kit";
import type { Identity } from "../libs/atproto/identity.ts";
import {
  identity as homeIdentity,
  signingKeyset,
  type standInServer,
} from "../libs/atproto/oauth/test-oauth-server.ts";
import type { AuthDatabase } from "../libs/auth/database.ts";
import { createAuth, createSessions } from "../libs/auth/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { createGrant } from "../libs/atproto/oauth/grant.ts";
import { type Did, IdentityError } from "../shared/identity/index.ts";
import { createSignInFollowUps, routeSessions } from "./sign-in-follow-ups.ts";
import { createMemberGrants, type GrantPools } from "./atproto-runtime.ts";

export const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
/** A sealer that seals with `kid`, whose bytes are all `fill`, and opens what one of `others` sealed too. */
export function sealerWith(kid: string, fill: number, others: Readonly<Record<string, number>> = {}) {
  const keys: Record<string, string> = {};
  for (const [name, byte] of Object.entries({ ...others, [kid]: fill })) {
    keys[name] = Buffer.alloc(32, byte).toString("base64");
  }
  const keyring = parseKeyring(JSON.stringify({ active: kid, keys }));
  if (keyring === undefined) throw new Error("test keyring did not parse");
  return createJweSealer(keyring);
}
export const sealer = sealerWith("k1", 7);

/** One API process's grants, with the wiring that ships, on these pools and this server. */
export const memberGrants = (
  pools: GrantPools,
  server: Pick<ReturnType<typeof standInServer>, "answer">,
  identity: Pick<Identity, "oauth" | "knownPds"> = homeIdentity,
  seal = sealer,
  userOf: (did: string) => Promise<string | null> = () => Promise.resolve(null),
  log: Logger = silent,
) =>
  createMemberGrants({
    ...pools,
    userOf,
    sealer: seal,
    log,
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    fetch: (input, init) =>
      server.answer(input instanceof Request ? new Request(input, init) : new Request(String(input), init)),
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
  });

const NONCE = `${"A".repeat(42)}Q`;

/** The sign-in the API ships over these grants, for an account named by its DID. */
export const grantOver = (
  grants: Pick<Awaited<ReturnType<typeof createMemberGrants>>, "signInParts">,
  log: Logger = silent,
) =>
  createGrant({
    ...grants.signInParts,
    resolveHandle: () => Promise.reject(new IdentityError("not_found")),
    log,
  });

/** What follows a sign-in, with nothing to do for anybody. */
export const idleFollowUps = () =>
  createSignInFollowUps({
    log: silent,
    chatAccount: undefined,
    memberLists: { ensure: () => Promise.resolve(undefined as never) },
    active: () => Promise.resolve(true),
    accountChecks: { request: () => Promise.resolve() },
    page: {
      runPageMutation: () => Promise.resolve(undefined as never),
      settlePage: () => Promise.resolve(),
      publishAudiences: () => Promise.resolve(undefined as never),
    },
    recordSignIn: () => Promise.resolve(),
  });

/** The sessions the API's routes get over these grants, follow-ups included, with nobody's account being deleted. */
export function sessionsOver(
  grants: Parameters<typeof grantOver>[0],
  database: AuthDatabase,
  deleting: (did: Did) => Promise<boolean> = () => Promise.resolve(false),
) {
  const auth = createAuth({
    database,
    secret: new Secret("s".repeat(48)),
    webOrigin: "https://unset.example",
    grant: grantOver(grants),
    erase: () => Promise.reject(new Error("no account is deleted here")),
    returned: () => Promise.resolve(),
    deleting,
    clientMetadataFetch: () => Promise.resolve(new Response(null, { status: 404 })),
    log: silent,
  });
  const sessions = createSessions(auth, {
    serializeErasure: (_did, work) => work(),
    askEmail: () => Promise.resolve("unknown_scope"),
    disconnectAgents: () => Promise.resolve(),
    log: silent,
  });
  return routeSessions(sessions, idleFollowUps(), undefined, silent);
}

/** A whole sign-in of `did`, by one browser: `agree` is what the member does at their server, `addBrowser` its session. */
export async function signInOver(
  grants: Parameters<typeof grantOver>[0],
  did: Did,
  agree: (url: URL) => Promise<URLSearchParams>,
  addBrowser: (session: string) => Promise<unknown>,
  removeBrowser: () => Promise<unknown> = async () => {},
): Promise<void> {
  const grant = grantOver(grants);
  const started = await grant.start(did, NONCE, AbortSignal.timeout(10_000));
  if (!started.ok) throw new Error(started.reason);
  const answer = await agree(new URL(started.url));
  const admit = async () => {
    const session = crypto.randomUUID();
    await addBrowser(session);
    return { result: true, session, undo: async () => void (await removeBrowser()) };
  };
  const finished = await grant.finish(answer, NONCE, () => Promise.resolve({ ok: true, admit }));
  if (!finished.ok) throw new Error(finished.reason);
}
