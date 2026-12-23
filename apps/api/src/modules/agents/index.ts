// Agents: the OAuth authorization server's public paths, the MCP endpoint, and the consent a member gives an agent.
// The public paths need no session (the server checks its own tokens); consent and connection routes need
// `manage_security`.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import { authz, isActiveMember } from "../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { AgentsPort } from "./contracts.ts";
import {
  AgentList,
  AgentNotFound,
  AgentParams,
  AgentRequestBody,
  ConsentAnswer,
  ConsentBody,
  PassedThrough,
  Refused,
  RequestQuery,
} from "./model.ts";

export type AgentDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly authorizer: Authorizer;
  readonly agents: AgentsPort;
};

/**
 * The client id a path ends with, as it is stored. Read from the address itself: Elysia's own parameter keeps `%2F` and
 * `%5C` encoded, so a slash and an id that holds a literal `%2F` look alike in it. Null when it is not encoded right.
 */
function clientIdOf(request: Request): string | null {
  try {
    return decodeURIComponent(new URL(request.url).pathname.split("/").at(-1) ?? "");
  } catch {
    return null;
  }
}

const manage = { resource: "account", action: "manage_security", whileInactive: "own account" } as const;
const passThrough = (summary: string, description: string) => ({
  public: true as const,
  parse: "none" as const,
  response: { 200: PassedThrough, ...ALWAYS },
  detail: { summary, description, tags: ["agents"] },
});

export function plugin({ sessions, authorizer, agents }: AgentDeps) {
  return new Elysia({ name: "agents" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/.well-known/oauth-authorization-server/api/auth",
      passThrough("Authorization server metadata (RFC 8414)", "Answered by the authorization server."),
      ({ request }) => agents.oauth(request),
    )
    .get(
      "/.well-known/oauth-protected-resource/mcp",
      passThrough("The MCP server's protected resource metadata (RFC 9728)", "Answered by the authorization server."),
      ({ request }) => agents.oauth(request),
    )
    .get(
      "/.well-known/oauth-protected-resource",
      passThrough("The same metadata at the well-known root (RFC 9728)", "Answered by the authorization server."),
      ({ request }) => agents.oauth(request),
    )
    .get(
      "/api/auth/oauth2/authorize",
      passThrough(
        "Starts an agent's authorization",
        "Web forwards the member's session as `Authorization: Bearer`. Without one, or without the member's consent, " +
          "the answer sends the browser to web's /connect page.",
      ),
      ({ request }) => agents.oauth(request),
    )
    .post(
      "/api/auth/oauth2/token",
      passThrough("Exchanges a code or refresh token for an access token", "Answered by the authorization server."),
      ({ request }) => agents.oauth(request),
    )
    .post(
      "/api/auth/oauth2/revoke",
      passThrough("Revokes an agent's token (RFC 7009)", "Answered by the authorization server."),
      ({ request }) => agents.oauth(request),
    )
    .post(
      "/mcp",
      passThrough(
        "The MCP server",
        "Needs an access token bound to this resource; the tools offered are the ones its scopes allow.",
      ),
      ({ request }) => agents.mcp(request),
    )
    .get(
      "/me/agent-requests",
      {
        authz: manage,
        query: RequestQuery,
        response: { 200: AgentRequestBody, ...Refused, ...ALWAYS },
        detail: {
          summary: "The agent and scopes an authorization asks the caller to allow",
          description: "Reads the client the signed query names; the consent page shows it before the member answers.",
          tags: ["agents"],
        },
      },
      async ({ request, query, status }) => {
        const result = await agents.describe(request.headers, query.oauth_query);
        if (!result.ok) return status(422, problem(422, result.reason));
        return { ...result.request, scopes: [...result.request.scopes] };
      },
    )
    .post(
      "/me/agent-consents",
      {
        authz: manage,
        parse: "json",
        body: ConsentBody,
        response: { 200: ConsentAnswer, ...Refused, ...ALWAYS },
        detail: {
          summary: "The caller allows or refuses an agent",
          description:
            "Records the answer for the signed query's client and scopes, and gives the address that returns the " +
            "browser to the agent: with a code when allowed, with `access_denied` when refused.",
          tags: ["agents"],
        },
      },
      async ({ session, request, body, status }) => {
        // Someone whose account is inactive may refuse an agent and allow none.
        const active = body.accept ? await isActiveMember(authorizer, session) : "allow";
        if (active === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (active === "deny") return status(403, problem(403, "forbidden"));
        const result = await agents.consent(request.headers, body.oauth_query, body.accept);
        if (!result.ok) return status(422, problem(422, result.reason));
        return { url: result.url };
      },
    )
    .get(
      "/me/agents",
      {
        authz: manage,
        response: {
          200: AgentList,
          401: Refused[401],
          403: Refused[403],
          503: Refused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The agents that can act for the caller",
          description:
            "Every client the caller allowed, the most recently allowed first, with the scopes allowed, when it " +
            "connected and when it last got a token (`lastUsedAt`, absent when none is stored: an expired one is deleted).",
          tags: ["agents"],
        },
      },
      async ({ request, status }) => {
        const result = await agents.list(request.headers);
        if (!result.ok) return status(401, problem(401, result.reason));
        return {
          data: result.agents.map((agent) => ({
            ...agent,
            scopes: [...agent.scopes],
          })),
        };
      },
    )
    .delete(
      "/me/agents/:clientId",
      {
        authz: manage,
        params: AgentParams,
        response: {
          204: t.Undefined(),
          401: Refused[401],
          403: Refused[403],
          ...AgentNotFound,
          503: Refused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Disconnect one of the caller's agents",
          description:
            "Deletes the caller's consent and every token of that client at once; its next MCP call is refused. " +
            "Needs no confirmation, since it only removes access. Another member's client is `not_found`.",
          tags: ["agents"],
        },
      },
      async ({ request, status }) => {
        const clientId = clientIdOf(request);
        const outcome = clientId === null ? "not_found" : await agents.disconnect(request.headers, clientId);
        if (outcome === "ok") return status(204, undefined);
        if (outcome === "not_found") return status(404, problem(404, outcome));
        return status(401, problem(401, outcome));
      },
    );
}
