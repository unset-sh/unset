// Agents reach a member's data through Unset's MCP server, with an OAuth access token the member allowed. Each tool
// names the one scope it needs, so a token reaches only the tools its scopes list, and each tool decides what the
// member's data shows to it: the first reads only what anyone can see.
import type { Did } from "../../domains/identity/index.ts";

/** The scopes an agent may ask for, one per kind of access. A later tool that reads more asks a new scope. */
export const AGENT_SCOPES = ["profile.read"] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];
/** What a member may allow: the agent scopes, and `offline_access` to stay connected past the access token. */
export const CONSENT_SCOPES = ["offline_access", ...AGENT_SCOPES] as const;
export type ConsentScope = (typeof CONSENT_SCOPES)[number];

/** How many MCP calls one agent connection (a member and a client) may make in an hour. */
export const AGENT_CALLS_PER_HOUR = 300;

/** Spends one call of a connection's hourly budget; over it, how many seconds until the window ends. */
export type AgentBudget = (
  userId: string,
  clientId: string,
) => Promise<{ readonly ok: true } | { readonly ok: false; readonly retryAfterS: number }>;

/** What a tool answers: data an agent may read, or a refusal it may show the member. */
export type ToolAnswer =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly message: string };

export type AgentTool = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly scope: AgentScope;
  /** Runs for the member who allowed the agent; a tool takes no other member's DID. */
  run(member: Did): Promise<ToolAnswer>;
};

/** An agent's request as its member's consent page shows it. `returnTo` is the redirect URI the signed request names. */
export type AgentRequest = {
  readonly client: { readonly id: string; readonly name?: string };
  readonly scopes: readonly ConsentScope[];
  readonly returnTo: string;
};

/** An agent connection: a client the member allowed, and when it last got a token. */
export type ConnectedAgent = {
  readonly clientId: string;
  readonly name?: string;
  readonly scopes: readonly ConsentScope[];
  readonly connectedAt?: string;
  readonly lastUsedAt?: string;
};

export type AgentsPort = {
  /** Answers one of the authorization server's public paths (modules/agents/index.ts) as web's origin would. */
  oauth(request: Request): Promise<Response>;
  /** Answers an MCP request once its access token checks out, with only the tools its scopes allow. */
  mcp(request: Request): Promise<Response>;
  /** The agent and scopes a signed authorization query asks the caller to allow. */
  describe(
    headers: Headers,
    oauthQuery: string,
  ): Promise<{ ok: true; request: AgentRequest } | { ok: false; reason: "invalid_request" }>;
  /** Records the caller's answer and gives the address that returns them to the agent. */
  consent(
    headers: Headers,
    oauthQuery: string,
    accept: boolean,
  ): Promise<{ ok: true; url: string } | { ok: false; reason: "invalid_request" }>;
  /** The caller's agent connections, the most recently allowed first; one entry per client. */
  list(
    headers: Headers,
  ): Promise<{ ok: true; agents: readonly ConnectedAgent[] } | { ok: false; reason: "no_session" }>;
  /** Removes the caller's consent and every token of one client at once; another member's client is `not_found`. */
  disconnect(headers: Headers, clientId: string): Promise<"ok" | "not_found" | "no_session">;
};
