// Agents: the OAuth authorization server's public paths, the MCP endpoint, and the consent a member gives an agent.
// Web forwards the public paths from its own origin, where agents find them; each is named here, and no other path of
// the authorization server answers. They are public, since an agent has no session: the server checks its own tokens
// and signatures, and the MCP endpoint answers only a verified access token. Allowing an agent changes what it may
// read of the member's, so describing and answering a request need `manage_security` on the caller's own account.
import { Elysia } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { AgentsPort } from "./contracts.ts";
import { AgentRequestBody, ConsentAnswer, ConsentBody, PassedThrough, Refused, RequestQuery } from "./model.ts";

export type AgentDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly authorizer: Authorizer;
  readonly agents: AgentsPort;
};

const manage = { resource: "account", action: "manage_security" } as const;
const passThrough = (summary: string, description: string) => ({
  public: true as const,
  parse: "none" as const,
  response: { 200: PassedThrough, ...ALWAYS },
  detail: { summary, description, tags: ["agents"] },
});

export function agentRoutes({ sessions, authorizer, agents }: AgentDeps) {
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
        return { client: result.request.client, scopes: [...result.request.scopes] };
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
      async ({ request, body, status }) => {
        const result = await agents.consent(request.headers, body.oauth_query, body.accept);
        if (!result.ok) return status(422, problem(422, result.reason));
        return { url: result.url };
      },
    );
}
