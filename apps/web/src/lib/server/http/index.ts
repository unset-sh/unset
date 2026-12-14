// The web server's HTTP kit: the config fragment, the security headers, health, the
// rate-limit primitive, the client address behind a trusted proxy and the drain.

export type { ClientIp } from "./client-ip.ts";
export { type HttpKitConfig, hostAllowed, httpKitConfig, loopbackAlias } from "./config.ts";
export { type HeaderSet, SECURITY_HEADERS } from "./headers.ts";
export { createHealth, type HealthState, type Readiness } from "./health.ts";
export { definePolicies, type Policy, type PolicyEntry, type PolicyName, type PolicyTable } from "./limits/policy.ts";
export { createRateLimiter, type RateLimiter } from "./limits/rate-limit.ts";
export { type CloseHook, drain, HOOK_TIMEOUT_MS } from "./shutdown.ts";
export { createClientIpResolver, createEdgeRequestId, type ProxySettings } from "./trusted-proxy.ts";
