// The paths of an agent's protocol calls and the methods each answers. server.ts reads this at run time, so it imports
// nothing.

/** The path a page in a browser could reach a member's data through, so one that names its origin has to be unset's own. */
export const MCP_PATH = "/mcp";

/** The MCP endpoint, the OAuth token and revoke endpoints, and the metadata agents read first. */
export const AGENT_PATHS: ReadonlyMap<string, readonly string[]> = new Map([
  [MCP_PATH, ["POST"]],
  ["/api/auth/oauth2/token", ["POST"]],
  ["/api/auth/oauth2/revoke", ["POST"]],
  ["/.well-known/oauth-authorization-server/api/auth", ["GET"]],
  ["/.well-known/oauth-protected-resource/mcp", ["GET"]],
  ["/.well-known/oauth-protected-resource", ["GET"]],
  ["/xrpc/com.atproto.space.confirmRegistration", ["POST"]],
  ["/xrpc/com.atproto.space.notifySpaceUpdate", ["POST"]],
]);

/** The paths that look up the agent a call names, which have their own limit (http/limits/policies.ts). */
export const CLIENT_PATHS: ReadonlySet<string> = new Set(["/api/auth/oauth2/token", "/api/auth/oauth2/revoke"]);

/** What a member's space host tells unset (docs/protocol/spaces.md), which has its own limit too. */
export const NOTICE_PATHS: ReadonlySet<string> = new Set([
  "/xrpc/com.atproto.space.confirmRegistration",
  "/xrpc/com.atproto.space.notifySpaceUpdate",
]);

/** How long that body may take to arrive. */
export const AGENT_BODY_MS = 10_000;

/** What server.ts calls for a path in AGENT_PATHS, once the SvelteKit side has built it (compose.ts). */
export type AgentLane = (request: Request, peer: string | undefined, reqId: string) => Promise<Response>;
