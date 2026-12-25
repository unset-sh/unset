// Revoking unset's grant on a community at that community's server, once its member's account is deleted
// (libs/postgres/group-grant-ends.ts). The library's own `revoke` needs a store and says nothing of a failure, so this
// asks through its server agent (@atproto/oauth-client 0.11.1, oauth-server-agent.js `request`).
import { AuthMethodUnsatisfiableError, type OAuthClient, OAuthResponseError } from "@atproto/oauth-client";
import { JoseKey } from "@atproto/jwk-jose";
import { untilAbort } from "@unset-sh/server-kit";
import type { SavedSession } from "../oauth/oauth-client.ts";

/** How long one server gets to end a grant. */
const REVOKE_MS = 10_000;

/** What revoking a grant needs, and all that is kept of one. */
export type EndedGrant = Pick<SavedSession, "authMethod" | "dpopJwk"> & {
  readonly iss: string;
  readonly token: string;
};

/** The refresh token when there is one: revoking it also ends the access tokens of its grant (RFC 7009 section 2.1). */
export const endedGrantOf = ({ authMethod, dpopJwk, tokenSet }: SavedSession): EndedGrant => ({
  authMethod,
  dpopJwk,
  iss: tokenSet.iss,
  token: tokenSet.refresh_token ?? tokenSet.access_token,
});

/**
 * `revoked`: its server said so. `refused`: no later try can end otherwise. `later`: it did not answer, or asks to be
 * asked again, no sooner than `notBefore` when it named a time.
 */
export type Revocation =
  { readonly outcome: "revoked" | "refused" } | { readonly outcome: "later"; readonly notBefore?: Date };

/** Refusals that say "not now" (RFC 9110 and 8470, RFC 6585), besides every 5xx. */
const NOT_NOW: readonly number[] = [408, 425, 429];

const responseOf = (error: unknown): Response | undefined =>
  typeof error === "object" && error !== null && "response" in error && error.response instanceof Response
    ? error.response
    : undefined;

/** `Retry-After` in seconds or as a date (RFC 9110 section 10.2.3). */
function retryAfter(response: Response, now: number): Date | undefined {
  const value = response.headers.get("retry-after");
  if (value === null) return undefined;
  const at = /^\d{1,9}$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isNaN(at) ? undefined : new Date(at);
}

function read(error: unknown, now: number): Revocation {
  // Our own key for it is gone, or the server takes none of our ways to say who we are.
  if (error instanceof AuthMethodUnsatisfiableError) return { outcome: "refused" };
  const response = responseOf(error);
  // The answer to a revocation is its status alone (RFC 7009 section 2.2); the library wants a JSON body and throws.
  if (response?.status === 200) return { outcome: "revoked" };
  const final =
    error instanceof OAuthResponseError &&
    error.status >= 400 &&
    error.status < 500 &&
    !NOT_NOW.includes(error.status) &&
    // The server could not read our public keys just now, which passes.
    error.error !== "invalid_client";
  if (final) return { outcome: "refused" };
  const notBefore = response === undefined ? undefined : retryAfter(response, now);
  return notBefore === undefined ? { outcome: "later" } : { outcome: "later", notBefore };
}

export function createGrantRevocation(client: Pick<OAuthClient, "serverFactory">) {
  return async (grant: EndedGrant, signal: AbortSignal): Promise<Revocation> => {
    try {
      let known = true;
      const ask = async () => {
        const key = await JoseKey.fromJWK(grant.dpopJwk);
        const server = await client.serverFactory.fromIssuer(grant.iss, grant.authMethod, key);
        known = server.serverMetadata.revocation_endpoint !== undefined;
        if (known) await server.request("revocation", { token: grant.token });
      };
      await untilAbort(ask(), AbortSignal.any([signal, AbortSignal.timeout(REVOKE_MS)]));
      return { outcome: known ? "revoked" : "refused" };
    } catch (error) {
      return read(error, Date.now());
    }
  };
}
