// Agents over Better Auth's MCP plugin and the MCP server SDK. The authorization server's public paths reach
// `auth.handler` only through modules/agents, which names each one; an MCP request runs once `requireMcpAuth` has
// checked its token's signature, issuer, audience and expiry, and the member's consent still covers its scopes, so a
// disconnect stops tokens already issued at once. Each message it holds then spends one call of the member's
// hourly budget.
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { returnAddress } from "@unset-sh/server-kit/return-address";
import { APIError } from "better-auth/api";
import { and, desc, eq, isNotNull, max, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import {
  AGENT_SCOPES,
  CONSENT_SCOPES,
  type AgentRequest,
  type AgentBudget,
  type AgentScope,
  type ConnectedAgent,
  type ConsentScope,
  type AgentsPort,
  type AgentTool,
} from "../../modules/agents/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import { agentResource, type Auth, readSession } from "./better-auth.ts";
import type { AuthDatabase } from "./database.ts";
import * as schema from "@unset-sh/db/auth-schema";

export type AgentsOptions = {
  readonly auth: Auth;
  readonly database: AuthDatabase;
  /** Web's origin: where agents reach these paths, so the plugin sees the URL they signed (DPoP `htu`). */
  readonly webOrigin: string;
  readonly tools: readonly AgentTool[];
  /** Whether the member's account is active: while it is not, no agent acts for them. */
  readonly active: (did: Did) => Promise<boolean>;
  /** The hourly MCP calls of all a member's agents; a store that cannot answer refuses the call. */
  readonly budget: AgentBudget;
  readonly log: Logger;
};

const isAgentScope = (scope: string): scope is AgentScope => (AGENT_SCOPES as readonly string[]).includes(scope);
const isConsentScope = (scope: string): scope is ConsentScope => (CONSENT_SCOPES as readonly string[]).includes(scope);

type Transaction = Parameters<Parameters<AuthDatabase["db"]["transaction"]>[0]>[0];

/** Deletes a member's consent and tokens for one client, or for every client; answers how many consents and refresh tokens went. */
async function removeAccess(tx: Transaction, userId: string, clientId?: string): Promise<number> {
  const theirs = (user: AnyPgColumn, client: AnyPgColumn) =>
    clientId === undefined ? eq(user, userId) : and(eq(user, userId), eq(client, clientId));
  const { oauthAccessToken: access, oauthRefreshToken: refreshTokens, oauthConsent: consent } = schema;
  await tx.delete(access).where(theirs(access.userId, access.clientId));
  const refresh = await tx
    .delete(refreshTokens)
    .where(theirs(refreshTokens.userId, refreshTokens.clientId))
    .returning({ id: refreshTokens.id });
  const consents = await tx
    .delete(consent)
    .where(theirs(consent.userId, consent.clientId))
    .returning({ id: consent.id });
  return refresh.length + consents.length;
}

/** A JSON-RPC error the MCP client can show, with no request id since none was read. */
const refusal = (status: number, message: string, headers: Record<string, string> = {}): Response =>
  Response.json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, { status, headers });

/**
 * How many JSON-RPC messages `request` holds. Protocol revision 2025-03-26, which the library still serves
 * (`SUPPORTED_PROTOCOL_VERSIONS`, @modelcontextprotocol/core 2.4.0), has a server take a batch, and the library runs each
 * message of one. https://modelcontextprotocol.io/specification/2025-03-26/basic#batching
 */
async function messagesIn(request: Request): Promise<number> {
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return Array.isArray(body) ? body.length : 1;
}

/** The same request as web received it, at web's origin. */
const atWebOrigin = (request: Request, webOrigin: string): Request => {
  const url = new URL(request.url);
  return new Request(new URL(url.pathname + url.search, webOrigin).href, request);
};

export async function disconnectAllAgents(database: AuthDatabase, userId: string): Promise<void> {
  await database.db.transaction((tx) => removeAccess(tx, userId));
}

export function createAgents({ auth, database, webOrigin, tools, active, budget, log }: AgentsOptions): AgentsPort {
  const { db } = database;

  /** The member behind a token's subject, or null once their account is gone. */
  async function memberOf(userId: string): Promise<Did | null> {
    const [linked] = await db
      .select({ did: schema.account.accountId })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, PROVIDER_ID)));
    return parseDid(linked?.did ?? "");
  }

  /**
   * Whether the member's newest consent for this client still covers every scope the token carries and was given before
   * the token was issued, so a token from before a disconnect stays refused after the member connects the agent again.
   */
  async function consented(
    userId: string,
    clientId: string,
    scopes: readonly string[],
    issuedAt: number,
  ): Promise<boolean> {
    const [newest] = await db
      .select({ scopes: schema.oauthConsent.scopes, createdAt: schema.oauthConsent.createdAt })
      .from(schema.oauthConsent)
      .where(and(eq(schema.oauthConsent.userId, userId), eq(schema.oauthConsent.clientId, clientId)))
      .orderBy(desc(sql`coalesce(${schema.oauthConsent.updatedAt}, ${schema.oauthConsent.createdAt})`))
      .limit(1);
    if (newest === undefined || newest.createdAt === null) return false;
    return issuedAt >= Math.floor(newest.createdAt.getTime() / 1000) && scopes.every((s) => newest.scopes.includes(s));
  }

  /** The token's member and user id when they may use it now, or the refusal to answer with. */
  async function allowed(sub: unknown, clientId: string, scopes: readonly string[], issuedAt: number) {
    const member = typeof sub === "string" ? await memberOf(sub) : null;
    if (typeof sub !== "string" || member === null) return refusal(401, "The member is gone.");
    if (!(await consented(sub, clientId, scopes, issuedAt))) return refusal(401, "The member disconnected this agent.");
    if (!(await active(member))) return refusal(403, "The member's account is not active.");
    return { member, userId: sub };
  }

  function serverFor(member: Did, granted: ReadonlySet<string>): McpServer {
    const server = new McpServer({ name: "unset", version: "0.1.0" });
    for (const tool of tools) {
      if (!granted.has(tool.scope)) continue;
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          annotations: { readOnlyHint: true },
        },
        async () => {
          const answer = await tool.run(member);
          if (!answer.ok)
            return {
              isError: true,
              content: [{ type: "text", text: answer.message }],
            };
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
      const claimed = authInfo?.extra?.["member"];
      const member = typeof claimed === "string" ? parseDid(claimed) : null;
      if (member === null) throw new Error("mcp: no verified member");
      return serverFor(member, new Set(authInfo?.scopes ?? []));
    },
    { onerror: (error) => log.warn("agents.mcp_failed", { kind: error.name }) },
  );

  async function userOf(headers: Headers): Promise<string | null> {
    const found = await readSession(auth, headers);
    return found?.user.id ?? null;
  }

  /** When each of the member's clients last got a token: JWT access tokens are not stored, refresh tokens are. */
  async function lastTokens(userId: string): Promise<Map<string, Date>> {
    const [access, refresh] = await Promise.all(
      [schema.oauthAccessToken, schema.oauthRefreshToken].map((table) =>
        db
          .select({ clientId: table.clientId, at: max(table.createdAt) })
          .from(table)
          .where(eq(table.userId, userId))
          .groupBy(table.clientId),
      ),
    );
    const newest = new Map<string, Date>();
    for (const { clientId, at } of [...(access ?? []), ...(refresh ?? [])]) {
      const kept = newest.get(clientId);
      if (at !== null && (kept === undefined || at > kept)) newest.set(clientId, at);
    }
    return newest;
  }

  /** Spends a call for each of `messages`; past the budget none of them runs. */
  async function spend(userId: string, messages: number) {
    let spent = await budget(userId);
    for (let next = 1; next < messages && spent.ok; next++) spent = await budget(userId);
    return spent;
  }

  const resource = agentResource(webOrigin);
  const verified = requireMcpAuth(
    auth,
    async (request, claims) => {
      const clientId = typeof claims["azp"] === "string" ? claims["azp"] : "";
      const scopes = typeof claims["scope"] === "string" ? claims["scope"].split(" ") : [];
      if (typeof claims.iat !== "number") return refusal(401, "The token has no issue time.");
      const found = await allowed(claims.sub, clientId, scopes, claims.iat).catch((error: unknown) => {
        log.logError(error);
        return refusal(503, "The agent's access cannot be checked right now.");
      });
      if (found instanceof Response) return found;
      const { member, userId } = found;
      const spent = await spend(userId, await messagesIn(request)).catch((error: unknown) => {
        log.logError(error);
        return null;
      });
      if (spent === null) return refusal(503, "The agent's call budget cannot be checked right now.");
      if (!spent.ok) {
        return refusal(429, "Your agents have used their calls for this hour.", {
          "retry-after": String(spent.retryAfterS),
        });
      }
      return mcpHandler.fetch(request, {
        authInfo: {
          token: "",
          clientId,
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
    async oauth(request) {
      const asked = atWebOrigin(request, webOrigin);
      // Better Auth's own read of the session asks nothing about the browser, so a first use is settled before it.
      const authorizes = new URL(asked.url).pathname.endsWith("/oauth2/authorize");
      if (authorizes && (await userOf(asked.headers)) === null) asked.headers.delete("authorization");
      return auth.handler(asked);
    },
    mcp: (request) => verified(atWebOrigin(request, webOrigin)),
    async describe(headers, oauthQuery) {
      const query = new URLSearchParams(oauthQuery);
      const clientId = query.get("client_id");
      const returnTo = query.get("redirect_uri");
      const scopes = (query.get("scope") ?? "").split(" ").filter(isConsentScope);
      if (clientId === null || returnTo === null || !scopes.some(isAgentScope))
        return { ok: false, reason: "invalid_request" };
      try {
        const client = await auth.api.getOAuthClientPublic({
          headers,
          query: { client_id: clientId },
        });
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
      // The one address the answer goes to, and one the browser may be sent to. The call below checks the signature of this same text.
      const [back, ...others] = new URLSearchParams(oauthQuery).getAll("redirect_uri");
      if (back === undefined || others.length > 0 || returnAddress(back) === null)
        return { ok: false, reason: "invalid_request" };
      try {
        const answer = await auth.api.oauth2Consent({
          headers,
          body: { accept, oauth_query: oauthQuery },
        });
        return { ok: true, url: answer.url };
      } catch (error) {
        // A deletion that started meanwhile ended the session, and the database refused the consent.
        if ((await userOf(headers)) === null) return { ok: false, reason: "invalid_request" };
        return invalid(error);
      }
    },
    async list(headers) {
      const userId = await userOf(headers);
      if (userId === null) return { ok: false, reason: "no_session" };
      const [consents, used] = await Promise.all([
        db
          .select({
            clientId: schema.oauthConsent.clientId,
            name: schema.oauthClient.name,
            scopes: schema.oauthConsent.scopes,
            createdAt: schema.oauthConsent.createdAt,
          })
          .from(schema.oauthConsent)
          .innerJoin(schema.oauthClient, eq(schema.oauthClient.clientId, schema.oauthConsent.clientId))
          .where(and(eq(schema.oauthConsent.userId, userId), isNotNull(schema.oauthConsent.createdAt)))
          .orderBy(desc(sql`coalesce(${schema.oauthConsent.updatedAt}, ${schema.oauthConsent.createdAt})`)),
        lastTokens(userId),
      ]);
      const newest = new Map<string, (typeof consents)[number]>();
      for (const consent of consents) if (!newest.has(consent.clientId)) newest.set(consent.clientId, consent);
      const agents = [...newest.values()].map(({ clientId, name, scopes, createdAt }): ConnectedAgent => {
        const lastUsedAt = used.get(clientId);
        return {
          clientId,
          ...(name === null ? {} : { name }),
          scopes: scopes.filter(isConsentScope),
          ...(createdAt === null ? {} : { connectedAt: createdAt.toISOString() }),
          ...(lastUsedAt === undefined ? {} : { lastUsedAt: lastUsedAt.toISOString() }),
        };
      });
      return { ok: true, agents };
    },
    async disconnect(headers, clientId) {
      const userId = await userOf(headers);
      if (userId === null) return "no_session";
      const removed = await db.transaction((tx) => removeAccess(tx, userId, clientId));
      return removed > 0 ? "ok" : "not_found";
    },
  };
}
