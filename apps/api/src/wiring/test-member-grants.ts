// An API process's grants for one member, for member-grants.integration.test.ts and the process it starts.
import { createSealer, parseKeyring } from "@unset-sh/seal";
import type { Identity } from "../libs/atproto/identity.ts";
import {
  identity as homeIdentity,
  signingKeyset,
  type standInServer,
} from "../libs/atproto/oauth/test-oauth-server.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { Logger } from "../shared/log/index.ts";
import { createGrant } from "../libs/atproto/oauth/grant.ts";
import { type Did, IdentityError } from "../shared/identity/index.ts";
import { createMemberGrants } from "./atproto-runtime.ts";

export const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
export const sealer = createSealer(keyring);

/** One API process's grants, with the wiring that ships, on these pools and this server. */
export const memberGrants = (
  pools: { pool: Pool; lockPool: Pool },
  server: Pick<ReturnType<typeof standInServer>, "answer">,
  identity: Pick<Identity, "oauth" | "knownPds"> = homeIdentity,
) =>
  createMemberGrants({
    ...pools,
    groupLockPool: pools.lockPool,
    sealer,
    log: silent,
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    fetch: (input, init) =>
      server.answer(input instanceof Request ? new Request(input, init) : new Request(String(input), init)),
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
  });

const NONCE = `${"A".repeat(42)}Q`;

/** The sign-in the API ships over these grants, for an account named by its DID. */
export const grantOver = (grants: Pick<Awaited<ReturnType<typeof createMemberGrants>>, "signInParts">) =>
  createGrant({
    ...grants.signInParts,
    resolveHandle: () => Promise.reject(new IdentityError("not_found")),
    log: silent,
  });

/** A whole sign-in of `did`, by one browser: `agree` is what the member does at their server. */
export async function signInOver(
  grants: Parameters<typeof grantOver>[0],
  did: Did,
  agree: (url: URL) => Promise<URLSearchParams>,
  addBrowser: () => Promise<unknown>,
): Promise<void> {
  const grant = grantOver(grants);
  const started = await grant.start(did, NONCE, AbortSignal.timeout(10_000));
  if (!started.ok) throw new Error(started.reason);
  const answer = await agree(new URL(started.url));
  await grant.signingIn(async () => {
    const finished = await grant.finish(answer, NONCE);
    if (!finished.ok) throw new Error(finished.reason);
    await addBrowser();
  });
}
