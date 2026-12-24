// Agents' protocol calls (docs/agents.md). They carry a bearer token, a PKCE code or nothing, never a cookie, and a token
// request is a form post with no Origin that SvelteKit's Origin check would refuse. So server.ts hands exactly AGENT_PATHS
// here, outside SvelteKit, under the path's methods, body cap and address limit; pages keep the check.
import { MAX_REQUEST_BODY_BYTES, untilAbort } from "@unset-sh/server-kit";
import type { AgentForwarder } from "../backend/agents.ts";
import type { ClientIp } from "../http/index.ts";
import type { Limiter } from "../http/limits/shared-limit.ts";
import { AGENT_PATHS, CLIENT_PATHS, NOTICE_PATHS, type AgentLane } from "./paths.ts";

const plain = (status: number, code: string, headers: Record<string, string> = {}): Response =>
  new Response(`${code}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

const policyFor = (pathname: string) => {
  if (NOTICE_PATHS.has(pathname)) return "spaceNotices";
  return CLIENT_PATHS.has(pathname) ? "agentClients" : "agents";
};

export function createAgentLane(options: {
  readonly forward: AgentForwarder;
  readonly limiter: Limiter;
  readonly clientIp: (headers: Headers, peer: string | undefined) => ClientIp | null;
  readonly deadlineMs: number;
}): AgentLane {
  return async (request, peer, reqId) => {
    const { pathname } = new URL(request.url);
    const methods = AGENT_PATHS.get(pathname);
    if (methods === undefined) return plain(404, "http.not_found");
    if (!methods.includes(request.method)) return plain(405, "http.method_not_allowed", { allow: methods.join(", ") });
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BODY_BYTES)
      return plain(413, "http.payload_too_large");
    const policy = policyFor(pathname);
    const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(options.deadlineMs)]);
    try {
      const counted = options.limiter.consume(policy, { ip: options.clientIp(request.headers, peer) });
      const verdict = await untilAbort(counted, deadline);
      if (!verdict.ok) return plain(429, "http.rate_limited", { "retry-after": String(verdict.retryAfterS) });
      return await options.forward(request, deadline, reqId);
    } catch {
      return plain(503, "service.unavailable");
    }
  };
}
