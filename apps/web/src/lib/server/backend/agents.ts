// Agents over the internal API (apps/api modules/agents): the consent page's two calls, the authorize step with the
// member's session, and the cookie-less protocol calls web passes on unchanged.
import { requestIdHeaders } from "@unset-sh/server-kit";
import type { ErrorCode } from "../../errors/index.ts";
import type { AccountWrites } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped, refusal } from "./responses.ts";

type Codes = CodesOf<
  | Api["me"]["agent-requests"]["get"]
  | Api["me"]["agent-consents"]["post"]
  | Api["me"]["agents"]["get"]
  | Api["me"]["agents"][":clientId"]["delete"]
>;

const AGENTS = {
  no_session: "login.session_ended",
  forbidden: "agents.forbidden",
  authorization_unavailable: "agents.unavailable",
  invalid_request: "agents.expired",
  not_found: "agents.not_found",
  failed: "agents.unavailable",
} as const satisfies Record<Codes, ErrorCode>;

/** Request headers an agent's protocol call keeps; a cookie never goes on. */
const REQUEST_HEADERS = ["accept", "authorization", "content-type", "dpop", "mcp-protocol-version", "mcp-session-id"];
/** Response headers the agent gets back. */
const RESPONSE_HEADERS = [
  "cache-control",
  "content-type",
  "dpop-nonce",
  "mcp-session-id",
  "pragma",
  "www-authenticate",
];

const kept = (from: Headers, names: readonly string[]): Headers => {
  const headers = new Headers();
  for (const name of names) {
    const value = from.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
};

export function createAgents({ api, as, fetcher, url }: BackendClient) {
  const writes: Pick<AccountWrites, "agentConsent" | "disconnectAgent"> = {
    agentConsent: (token, deadline, oauthQuery, accept) =>
      call(async () => {
        const result = await api.me["agent-consents"].post({ oauth_query: oauthQuery, accept }, as(token, deadline));
        if (result.error) return mapped(result.error, AGENTS);
        return { ok: true, url: result.data.url };
      }),

    disconnectAgent: (token, clientId, deadline) =>
      call(async () => {
        const result = await api.me.agents({ clientId }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, AGENTS);
        return { ok: true };
      }),
  };
  return {
    /** The agent and scopes the authorization server's signed `oauthQuery` asks the member to allow. */
    agentRequest: (token: string, deadline: AbortSignal, oauthQuery: string) =>
      answer(
        () => api.me["agent-requests"].get({ query: { oauth_query: oauthQuery }, ...as(token, deadline) }),
        AGENTS,
        ({ client, scopes, returnTo }) => ({ request: { client, scopes, returnTo } }),
      ),

    /** The agents that can act for the member, newest first. */
    agents: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.agents.get(as(token, deadline)),
        AGENTS,
        (data) => ({ agents: data.data }),
      ),

    /** The authorization server's next address for an agent's authorize `search`, as the member if signed in. */
    agentAuthorize: (token: string | undefined, deadline: AbortSignal, search: string) =>
      call(async () => {
        const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
        const response = await fetcher(`${url}/api/auth/oauth2/authorize${search}`, {
          headers,
          redirect: "manual",
          signal: deadline,
        });
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (response.status >= 300 && response.status < 400 && location !== null)
          return { ok: true as const, location };
        return refusal("agents.expired");
      }),
    ...writes,
  };
}

/**
 * Passes an agent's protocol call (agents/lane.ts) to backend at the same path, with only its protocol headers and the
 * request id server.ts gave it, as it runs outside SvelteKit's request.
 */
export function createAgentForwarder({ fetcher, url }: BackendClient) {
  return async (request: Request, deadline: AbortSignal, reqId: string): Promise<Response> => {
    const { pathname, search } = new URL(request.url);
    const body = request.method === "GET" ? undefined : await request.arrayBuffer();
    const headers = kept(request.headers, REQUEST_HEADERS);
    for (const [name, value] of Object.entries(requestIdHeaders(reqId))) headers.set(name, value);
    const answer = await fetcher(`${url}${pathname}${search}`, {
      method: request.method,
      headers,
      redirect: "manual",
      signal: deadline,
      ...(body === undefined ? {} : { body }),
    });
    return new Response(answer.body, { status: answer.status, headers: kept(answer.headers, RESPONSE_HEADERS) });
  };
}

export type AgentForwarder = ReturnType<typeof createAgentForwarder>;
