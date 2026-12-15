// The paths of an agent's protocol calls and the methods each answers. server.ts reads this at run time, so it imports
// nothing.

/** The MCP endpoint, the OAuth token and revoke endpoints, and the metadata agents read first. */
export const AGENT_PATHS: ReadonlyMap<string, readonly string[]> = new Map([
  ["/mcp", ["POST"]],
  ["/api/auth/oauth2/token", ["POST"]],
  ["/api/auth/oauth2/revoke", ["POST"]],
  ["/.well-known/oauth-authorization-server/api/auth", ["GET"]],
  ["/.well-known/oauth-protected-resource/mcp", ["GET"]],
  ["/.well-known/oauth-protected-resource", ["GET"]],
  ["/xrpc/com.atproto.space.confirmRegistration", ["POST"]],
  ["/xrpc/com.atproto.space.notifySpaceUpdate", ["POST"]],
]);

/** The largest body an agent's call may carry. */
export const AGENT_MAX_BODY = 64 * 1024;

/** What server.ts calls for a path in AGENT_PATHS, once the SvelteKit side has built it (compose.ts). */
export type AgentLane = (request: Request, peer: string | undefined, reqId: string) => Promise<Response>;
