// Agents' protocol calls (docs/agents.md). Each carries a bearer token, a PKCE code or nothing, never a cookie, and a
// token request is a form post with no Origin, which SvelteKit's Origin check refuses before any hook (kit 3.2.0
// src/runtime/server/respond.js). So server.ts hands exactly AGENT_PATHS here, outside SvelteKit: the path's methods,
// the body cap and the address limit apply, then backend answers. Pages keep SvelteKit's check.
import type { AgentForwarder } from "../backend/agents.ts";
import type { ClientIp } from "../http/index.ts";
import type { Limiter } from "../http/limits/shared-limit.ts";
import { AGENT_MAX_BODY, AGENT_PATHS, type AgentLane } from "./paths.ts";

const plain = (status: number, code: string, headers: Record<string, string> = {}): Response =>
  new Response(`${code}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

export function createAgentLane(options: {
  readonly forward: AgentForwarder;
  readonly limiter: Limiter;
  readonly clientIp: (headers: Headers, peer: string | undefined) => ClientIp | null;
  readonly deadlineMs: number;
}): AgentLane {
  return async (request, peer) => {
    const methods = AGENT_PATHS.get(new URL(request.url).pathname);
    if (methods === undefined) return plain(404, "http.not_found");
    if (!methods.includes(request.method)) return plain(405, "http.method_not_allowed", { allow: methods.join(", ") });
    if (Number(request.headers.get("content-length") ?? 0) > AGENT_MAX_BODY)
      return plain(413, "http.payload_too_large");
    const verdict = await options.limiter.consume("agents", { ip: options.clientIp(request.headers, peer) });
    if (!verdict.ok) return plain(429, "http.rate_limited", { "retry-after": String(verdict.retryAfterS) });
    try {
      return await options.forward(request, AbortSignal.timeout(options.deadlineMs));
    } catch {
      return plain(503, "service.unavailable");
    }
  };
}
