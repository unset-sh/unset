// An API process's grants for one member, for member-grants.integration.test.ts and the process it starts.
import { createSealer, parseKeyring } from "@unset-sh/seal";
import type { Identity } from "../libs/atproto/identity.ts";
import {
  identity as homeIdentity,
  signingKeyset,
  type standInServer,
} from "../libs/atproto/oauth/test-oauth-server.ts";
import type { Logger } from "../shared/log/index.ts";
import { createMemberGrants, type GrantPools } from "./atproto-runtime.ts";

export const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
export const sealer = createSealer(keyring);

/** One API process's grants, with the wiring that ships, on these pools and this server. */
export const memberGrants = (
  pools: GrantPools,
  server: Pick<ReturnType<typeof standInServer>, "answer">,
  identity: Pick<Identity, "oauth" | "knownPds"> = homeIdentity,
  userOf: (did: string) => Promise<string | null> = () => Promise.resolve(null),
) =>
  createMemberGrants({
    ...pools,
    userOf,
    sealer,
    log: silent,
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    fetch: (input, init) =>
      server.answer(input instanceof Request ? new Request(input, init) : new Request(String(input), init)),
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
  });
