// Agents over Better Auth's MCP plugin and the MCP server SDK. The authorization server's public paths reach
// `auth.handler` only through modules/agents, which names each one; an MCP request runs once `requireMcpAuth` has
// checked its token's signature, issuer, audience and expiry.
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { APIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import {
  AGENT_SCOPES,
  CONSENT_SCOPES,
  type AgentRequest,
  type AgentScope,
  type ConsentScope,
  type AgentsPort,
  type AgentTool,
} from "../../modules/agents/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import { agentResource, type Auth } from "./better-auth.ts";
import type { AuthDatabase } from "./database.ts";
import * as schema from "./schema.ts";

export type AgentsOptions = {
  readonly auth: Auth;
  readonly database: AuthDatabase;
  /** Web's origin: where agents reach these paths, so the plugin sees the URL they signed (DPoP `htu`). */
  readonly webOrigin: string;
  readonly tools: readonly AgentTool[];
  readonly log: Logger;
};

const isAgentScope = (scope: string): scope is AgentScope => (AGENT_SCOPES as readonly string[]).includes(scope);
const isConsentScope = (scope: string): scope is ConsentScope => (CONSENT_SCOPES as readonly string[]).includes(scope);

/** The same request as web received it, at web's origin. */
const atWebOrigin = (request: Request, webOrigin: string): Request => {
  const url = new URL(request.url);
  return new Request(new URL(url.pathname + url.search, webOrigin).href, request);
};

export async function disconnectAllAgents(database: AuthDatabase, userId: string): Promise<void> {
  await database.db.transaction(async (tx) => {
    await tx.delete(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, userId));
    await tx.delete(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId));
    await tx.delete(schema.oauthConsent).where(eq(schema.oauthConsent.userId, userId));
  });
}

export function createAgents({ auth, database, webOrigin, tools, log }: AgentsOptions): AgentsPort {
  const { db } = database;

  /** The member behind a token's subject, or null once their account is gone. */
  async function memberOf(userId: string): Promise<Did | null> {
    const [linked] = await db
      .select({ did: schema.account.accountId })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, PROVIDER_ID)));
    return parseDid(linked?.did ?? "");
  }

  function serverFor(member: Did, granted: ReadonlySet<string>): McpServer {
    const server = new McpServer({ name: "unset", version: "0.1.0" });
    for (const tool of tools) {
      if (!granted.has(tool.scope)) continue;
      server.registerTool(
        tool.name,
        { title: tool.title, description: tool.description, annotations: { readOnlyHint: true } },
        async () => {
          const answer = await tool.run(member);
          if (!answer.ok) return { isError: true, content: [{ type: "text", text: answer.message }] };
          return {
            content: [{ type: "text", text: JSON.stringify(answer.value) }],
            structuredContent: { ...answer.value },
          };
        },
      );
    }
    return server;
  }

  const mcpHandler = createMcpHandler(
    ({ authInfo }) => {
      const member = parseDid(String(authInfo?.extra?.["member"] ?? ""));
      if (member === null) throw new Error("mcp: no verified member");
      return serverFor(member, new Set(authInfo?.scopes ?? []));
    },
    { onerror: (error) => log.warn("agents.mcp_failed", { kind: error.name }) },
  );

  const resource = agentResource(webOrigin);
  const verified = requireMcpAuth(
    auth,
    async (request, claims) => {
      const member = typeof claims.sub === "string" ? await memberOf(claims.sub) : null;
      if (member === null) {
        return Response.json(
          { jsonrpc: "2.0", error: { code: -32001, message: "The member is gone." }, id: null },
          { status: 401 },
        );
      }
      const scopes = typeof claims["scope"] === "string" ? claims["scope"].split(" ") : [];
      return mcpHandler.fetch(request, {
        authInfo: {
          token: "",
          clientId: typeof claims["azp"] === "string" ? claims["azp"] : "",
          scopes,
          ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
          extra: { member },
        },
      });
    },
    { resource },
  );

  const invalid = (error: unknown) => {
    if (error instanceof APIError) return { ok: false as const, reason: "invalid_request" as const };
    throw error;
  };

  return {
    oauth: (request) => auth.handler(atWebOrigin(request, webOrigin)),
    mcp: (request) => verified(atWebOrigin(request, webOrigin)),
    async describe(headers, oauthQuery) {
      const query = new URLSearchParams(oauthQuery);
      const clientId = query.get("client_id");
      const returnTo = query.get("redirect_uri");
      const scopes = (query.get("scope") ?? "").split(" ").filter(isConsentScope);
      if (clientId === null || returnTo === null || !scopes.some(isAgentScope))
        return { ok: false, reason: "invalid_request" };
      try {
        const client = await auth.api.getOAuthClientPublic({ headers, query: { client_id: clientId } });
        const request: AgentRequest = {
          client: {
            id: clientId,
            ...(typeof client.client_name === "string" ? { name: client.client_name } : {}),
          },
          scopes,
          returnTo,
        };
        return { ok: true, request };
      } catch (error) {
        return invalid(error);
      }
    },
    async consent(headers, oauthQuery, accept) {
      try {
        const answer = await auth.api.oauth2Consent({ headers, body: { accept, oauth_query: oauthQuery } });
        return { ok: true, url: answer.url };
      } catch (error) {
        return invalid(error);
      }
    },
  };
}
