// A member acting as their group in one of its spaces: their PDS
// signs service auth for org.atgrp.internal.getGroupAuth, and unset sends it with a DPoP proof from a key made for this
// one token. The host answers a 15-minute token bound to that key, scoped to what the member's roles may write in the
// space as the group, or to making the space when it is not there yet. Nothing is kept: each save asks again.
import {
  type AtprotoDid,
  type AtprotoOAuthScope,
  type OAuthClient,
  OAuthServerAgent,
  OAuthSession,
  type SessionGetter,
} from "@atproto/oauth-client";
import type { Did } from "../../../shared/identity/index.ts";
import type { MemberFailure, MemberResult } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import { writeCheckedFetch } from "../write-check.ts";
import { hostAgent } from "./host-agent.ts";
import { memberServiceAuth } from "./membership.ts";
import { retryingNonce } from "./provision.ts";

export const GET_GROUP_AUTH = "org.atgrp.internal.getGroupAuth";
const CALL_TIMEOUT_MS = 10_000;

export type ActAsGroupOptions = {
  /** The host's public URL, its OAuth issuer. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly client: OAuthClient;
  readonly pdsCall: PdsCall;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

/** Calls the host as `group`, in `space`, for the member, until its token ends; `memberClient` makes a client of it. */
export type GroupSession = Pick<OAuthSession, "fetchHandler">;
export type ActAsGroup = (member: Did, group: Did, space: string) => Promise<MemberResult<GroupSession>>;
/** The same, with what the host lets the member write: its token's scope. */
export type ScopedAsGroup = (
  member: Did,
  group: Did,
  space: string,
) => Promise<MemberResult<GroupSession & { readonly scope: string }>>;

class GroupTokens extends OAuthServerAgent {
  /** getGroupAuth, whose DPoP nonce challenge is a resource server's 401 (provision.ts `retryingNonce`). */
  groupAuth(serviceAuth: string, group: Did, space: string): Promise<Response> {
    return retryingNonce(() =>
      this.dpopFetch(new URL(`/xrpc/${GET_GROUP_AUTH}`, this.issuer).href, {
        method: "POST",
        headers: { authorization: `Bearer ${serviceAuth}`, "content-type": "application/json" },
        body: JSON.stringify({ group, space }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      }),
    );
  }
}

const refused = (status: number, error: unknown): MemberFailure => {
  if (status >= 500) return "host_unreachable";
  if (error === "Forbidden" || error === "NotAuthorized") return "forbidden";
  return error === "GroupNotFound" ? "not_found" : "failed";
};

export function createActAsGroup(options: ActAsGroupOptions): ScopedAsGroup {
  const hostFetch = boundAtprotoFetch(options.fetch);
  return async (member, group, space) => {
    const auth = await memberServiceAuth(options.pdsCall, options.did, member, GET_GROUP_AUTH);
    if (!auth.ok) return auth;
    try {
      const server = await hostAgent(GroupTokens, options.client, options.url, hostFetch);
      const response = await server.groupAuth(auth.value, group, space);
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) return { ok: false, failure: refused(response.status, body.error) };
      if (body.did !== group || typeof body.accessJwt !== "string" || typeof body.scope !== "string")
        return { ok: false, failure: "failed" };
      const tokenSet = {
        iss: server.issuer,
        sub: group as AtprotoDid,
        aud: options.url.href,
        scope: body.scope as AtprotoOAuthScope,
        access_token: body.accessJwt,
        token_type: "DPoP" as const,
        ...(typeof body.expiresAt === "string" ? { expires_at: body.expiresAt } : {}),
      };
      // A group token is never refreshed: the session only ever has this one.
      const session = { dpopKey: server.dpopKey, authMethod: server.authMethod, tokenSet };
      const getter = {
        getSession: () => Promise.resolve(session),
        delStored: () => Promise.resolve(),
      } as unknown as SessionGetter;
      const acting = new OAuthSession(server, group as AtprotoDid, getter, writeCheckedFetch(hostFetch));
      return { ok: true, value: Object.assign(acting, { scope: body.scope }) };
    } catch {
      return { ok: false, failure: "host_unreachable" };
    }
  };
}
