// unset as an OAuth client of the group host, which is also an authorization server (bluesky-social/group-host
// 0.13.0): @atproto/oauth-client 0.9.8's OAuthServerAgent, with a fresh DPoP key each time, so founding and acting as a
// group reuse its DPoP proofs, nonce cache and client assertion.
import { type OAuthClient, OAuthServerAgent } from "@atproto/oauth-client";
import type { Fetch } from "../../egress/index.ts";

type AgentArgs = ConstructorParameters<typeof OAuthServerAgent>;

/** unset's client authentication: private_key_jwt with its ES256 signing key, or a thrown startup error. */
export function clientAuth(client: OAuthClient) {
  const keyset = client.keyset;
  const kid = keyset && [...keyset.list({ usage: "sign", alg: "ES256" })].find((key) => key.kid)?.kid;
  if (keyset === undefined || kid === undefined)
    throw new Error("the group host needs unset's ES256 client signing key");
  return { keyset, authMethod: { method: "private_key_jwt", kid } as const };
}

/** An agent of `Kind` for the host at `url`, holding a DPoP key made for it. */
export async function hostAgent<T extends OAuthServerAgent>(
  Kind: new (...args: AgentArgs) => T,
  client: OAuthClient,
  url: URL,
  fetch: Fetch,
): Promise<T> {
  const { keyset, authMethod } = clientAuth(client);
  const metadata = await client.oauthResolver.getAuthorizationServerMetadata(url.origin);
  const dpopKey = await client.runtime.generateKey(metadata.dpop_signing_alg_values_supported ?? ["ES256"]);
  return new Kind(
    authMethod,
    dpopKey,
    metadata,
    client.clientMetadata,
    client.serverFactory.dpopNonceCache,
    client.oauthResolver,
    client.runtime,
    keyset,
    Object.assign(fetch, { preconnect: () => undefined }),
  );
}
