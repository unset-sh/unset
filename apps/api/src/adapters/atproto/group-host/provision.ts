// Founding a community on the group host (bluesky-social/group-host 0.13.0, lexicons/org/atgrp/internal). The host
// starts groups only for its founders (INVITE_REQUIRED), and takes unset's word for one: an admission unset signs
// with its #atproto key (FOUNDER_ISSUERS). So for the signed-in member, unset
//   1. asks their PDS for service auth to the host, for redeemAdmission and for provisionGroup,
//   2. redeems its admission for them (org.atgrp.internal.redeemAdmission; a founder already is answered the same),
//   3. calls org.atgrp.internal.provisionGroup, open to anyone who asks to join (the host's default is approval, and
//      unset has no screen yet for admitting people), as an OAuth client: the member's service auth names the founder, and
//      the body carries unset's client assertion with a DPoP proof, as at the host's token endpoint. The answer holds a
//      token response for the new group, kept as the member's grant on it,
//   4. ends the founder status the admission gave (org.atgrp.internal.removeFounder, by unset's own service auth, which
//      the host takes from its operators, HOST_ADMINS), whatever step 3 did, so a member founds only through unset and
//      its checks, never by calling createGroup on the host directly (Alex, 2026-12-08). Their groups stay.
// The DPoP proof and client assertion come from @atproto/oauth-client 0.9.8's own OAuthServerAgent (dpopFetch,
// clientCredentialsFactory), extended only to post to the XRPC route and answer its nonce challenge, and its token set is
// checked as exchangeCode checks one (verifyIssuer: the group's DID must name this host as its authorization server).
import {
  atprotoOAuthTokenResponseSchema,
  type OAuthClient,
  OAuthServerAgent,
  type Session,
  type TokenSet,
} from "@atproto/oauth-client";
import type { Did } from "../../../domains/identity/index.ts";
import type { FoundFailure, FoundOutcome, NewCommunity } from "../../../modules/communities/contracts.ts";
import type { PdsResult } from "../pds/pds-call.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { isDpopNonceHandshake } from "../pds/pds-errors.ts";
import type { Fetch } from "../../egress/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";

const REDEEM = "org.atgrp.internal.redeemAdmission";
const PROVISION = "org.atgrp.internal.provisionGroup";
const REMOVE_FOUNDER = "org.atgrp.internal.removeFounder";
/** The admission's lifetime; group-host takes service auth of up to ten minutes. */
const ADMISSION_TTL_S = 600;
const CALL_TIMEOUT_MS = 10_000;

/**
 * The agent's dpopFetch is built for an authorization server (dist/oauth-server-agent.js `isAuthServer: true`), so it
 * retries only a 400 naming use_dpop_nonce. provisionGroup is an XRPC route and challenges as a resource server does,
 * a 401 with `WWW-Authenticate: DPoP error="use_dpop_nonce"`; the nonce is cached by then, so one fresh request answers it.
 */
export async function retryingNonce(send: () => Promise<Response>): Promise<Response> {
  const response = await send();
  return response.status === 401 && isDpopNonceHandshake(response) ? send() : response;
}

class GroupProvisioning extends OAuthServerAgent {
  async provision(serviceAuth: string, input: Record<string, unknown>): Promise<Response | TokenSet> {
    const send = async () => {
      const { payload } = await this.clientCredentialsFactory();
      if (payload === undefined || !("client_assertion" in payload))
        throw new Error("unset authenticates with private_key_jwt");
      return this.dpopFetch(new URL(`/xrpc/${PROVISION}`, this.issuer).href, {
        method: "POST",
        headers: { authorization: `Bearer ${serviceAuth}`, "content-type": "application/json" },
        body: JSON.stringify({
          ...input,
          clientId: payload.client_id,
          clientAssertionType: payload.client_assertion_type,
          clientAssertion: payload.client_assertion,
        }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    };
    const response = await retryingNonce(send);
    if (!response.ok) return response;
    const now = Date.now();
    const answer = (await response.json()) as { session?: unknown };
    const token = atprotoOAuthTokenResponseSchema.parse(answer.session);
    const aud = await this.verifyIssuer(token.sub);
    return {
      aud,
      sub: token.sub,
      iss: this.issuer,
      scope: token.scope,
      access_token: token.access_token,
      token_type: token.token_type,
      ...(token.refresh_token === undefined ? {} : { refresh_token: token.refresh_token }),
      ...(token.expires_in === undefined ? {} : { expires_at: new Date(now + token.expires_in * 1000).toISOString() }),
    };
  }
}

export type GroupFoundingOptions = {
  /** The host's public URL, its OAuth issuer. */
  readonly url: URL;
  /** Its service DID, did:web of its host as group-host defaults SERVICE_DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  readonly client: OAuthClient;
  readonly pdsCall: PdsCall;
  /** The scope unset asks for on a community it founds; its client metadata declares each entry. */
  readonly scope: string;
  readonly saveGrant: (member: Did, group: Did, session: Session) => Promise<void>;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
  readonly log: Logger;
};

const pdsFailure = (result: Exclude<PdsResult<unknown>, { kind: "ok" }>): FoundFailure => {
  switch (result.kind) {
    case "transient":
      return "host_unreachable";
    case "auth_dead":
      return "session_ended";
    case "scope_missing":
      return "scope_missing";
    default:
      return "invalid";
  }
};

async function errorName(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === "string" ? body.error : undefined;
}

/** A fetch that never got an answer: the host is down or slow, not wrong. */
const unreachable = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "TimeoutError" || error.name === "AbortError" || error.name === "TypeError");

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function createGroupFounding(options: GroupFoundingOptions) {
  const { client, identity, log } = options;
  const hostFetch = boundAtprotoFetch(options.fetch);
  const keyset = client.keyset;
  const kid = keyset && [...keyset.list({ usage: "sign", alg: "ES256" })].find((key) => key.kid)?.kid;
  if (keyset === undefined || kid === undefined) throw new Error("founding needs unset's ES256 client signing key");
  const authMethod = { method: "private_key_jwt", kid } as const;
  let handleDomain: Promise<string> | undefined;

  /** The host's one handle domain (com.atproto.server.describeServer availableUserDomains, such as `.c.unset.name`). */
  const domain = (): Promise<string> => {
    handleDomain ??= (async () => {
      const response = await hostFetch(new URL("/xrpc/com.atproto.server.describeServer", options.url), {
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`describeServer answered ${response.status}`);
      const body = (await response.json()) as { availableUserDomains?: unknown };
      const [first] = Array.isArray(body.availableUserDomains) ? body.availableUserDomains : [];
      if (typeof first !== "string" || !first.startsWith(".")) throw new Error("describeServer names no handle domain");
      return first;
    })();
    return handleDomain.catch((error: unknown) => {
      handleDomain = undefined;
      throw error;
    });
  };

  const serviceAuth = (member: Did, lxm: string) =>
    options.pdsCall(
      {
        memo: new Map(),
        deadline: AbortSignal.timeout(CALL_TIMEOUT_MS),
        deadlineAt: performance.now() + CALL_TIMEOUT_MS,
      },
      member,
      async (agent) => (await agent.com.atproto.server.getServiceAuth({ aud: options.did, lxm })).data.token,
      { idempotent: true },
    );

  const redeem = async (bearer: string, member: Did): Promise<FoundFailure | undefined> => {
    const token = await identity.signServiceJwt({ aud: options.did, lxm: REDEEM, sub: member, ttlS: ADMISSION_TTL_S });
    const response = await hostFetch(new URL(`/xrpc/${REDEEM}`, options.url), {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (response.ok) return undefined;
    return response.status >= 500 ? "host_unreachable" : "not_allowed";
  };

  /** Two tries; a host that still keeps the member as a founder is logged, and their next founding tries again. */
  const endFounder = async (member: Did): Promise<void> => {
    let kept: Record<string, string | number> = {};
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const token = await identity.signServiceJwt({ aud: options.did, lxm: REMOVE_FOUNDER, ttlS: 60 });
        const response = await hostFetch(new URL(`/xrpc/${REMOVE_FOUNDER}`, options.url), {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ did: member }),
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
        if (response.ok) return;
        kept = { status: response.status };
        if (response.status < 500) break;
      } catch (error) {
        kept = { kind: error instanceof Error ? error.name : "unknown" };
      }
    }
    log.warn("community.founder_kept", kept);
  };

  const provision = async (bearer: string, input: Record<string, unknown>) => {
    const metadata = await client.oauthResolver.getAuthorizationServerMetadata(options.url.origin);
    const dpopKey = await client.runtime.generateKey(metadata.dpop_signing_alg_values_supported ?? ["ES256"]);
    const agent = new GroupProvisioning(
      authMethod,
      dpopKey,
      metadata,
      client.clientMetadata,
      client.serverFactory.dpopNonceCache,
      client.oauthResolver,
      client.runtime,
      keyset,
      Object.assign(hostFetch, { preconnect: () => undefined }),
    );
    const answer = await agent.provision(bearer, input);
    return answer instanceof Response ? answer : { dpopKey, authMethod, tokenSet: answer };
  };

  const provisionFor = async (
    member: Did,
    community: NewCommunity,
    handle: string,
    bearer: string,
  ): Promise<FoundOutcome> => {
    let made: Awaited<ReturnType<typeof provision>>;
    try {
      made = await provision(bearer, {
        handle,
        displayName: community.displayName,
        ...(community.description === undefined ? {} : { description: community.description }),
        scope: options.scope,
        joinPolicy: "open",
      });
    } catch (error) {
      log.warn("community.found_failed", { phase: "provision", kind: error instanceof Error ? error.name : "unknown" });
      return { ok: false, failure: unreachable(error) ? "host_unreachable" : "failed" };
    }
    if (made instanceof Response) {
      const name = await errorName(made);
      if (name === "HandleTaken") return { ok: false, failure: "handle_taken" };
      if (name === "NotAllowed") return { ok: false, failure: "not_allowed" };
      log.warn("community.found_failed", {
        phase: "provision",
        status: made.status,
        ...(name ? { reason: name } : {}),
      });
      return { ok: false, failure: made.status >= 500 ? "host_unreachable" : "failed" };
    }
    // The group now exists with the member as its founder, so only unset's grant on it can still be lost: one more try,
    // then the member is told it exists.
    const group = made.tokenSet.sub as Did;
    const save = () => options.saveGrant(member, group, made);
    try {
      await save().catch(save);
    } catch (error) {
      log.error("community.found_failed", { phase: "grant", kind: error instanceof Error ? error.name : "unknown" });
      return { ok: false, failure: "incomplete" };
    }
    return { ok: true, did: group, handle };
  };

  return async function found(member: Did, community: NewCommunity): Promise<FoundOutcome> {
    if (!LABEL.test(community.name)) return { ok: false, failure: "invalid" };
    const handle = await domain()
      .then((suffix) => `${community.name}${suffix}`)
      .catch(() => undefined);
    if (handle === undefined) return { ok: false, failure: "host_unreachable" };

    const redeemAuth = await serviceAuth(member, REDEEM);
    if (redeemAuth.kind !== "ok") return { ok: false, failure: pdsFailure(redeemAuth) };
    const provisionAuth = await serviceAuth(member, PROVISION);
    if (provisionAuth.kind !== "ok") return { ok: false, failure: pdsFailure(provisionAuth) };
    const refused = await redeem(redeemAuth.value, member).catch((): FoundFailure => "host_unreachable");
    if (refused !== undefined) return { ok: false, failure: refused };
    try {
      return await provisionFor(member, community, handle, provisionAuth.value);
    } finally {
      await endFounder(member);
    }
  };
}
