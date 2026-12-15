// Readiness: whether the server can serve requests now.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/http/route-guards.ts";
import { ALWAYS, UNTRUSTED_ORIGIN } from "../../server/http/problem.ts";
import { HealthOk, HealthUnavailable } from "./model.ts";
import { isReady, type Probes } from "./service.ts";

export type HealthDeps = AuthzDeps & { readonly probes: Probes };

export function healthRoutes({ sessions, authorizer, probes }: HealthDeps) {
  return new Elysia({ name: "health" }).use(authz({ sessions, authorizer })).get(
    "/health",
    {
      public: true,
      // The origin gate (internal-api.ts) refuses a cookie without web's Origin on every route, this one too.
      response: { 200: HealthOk, 403: UNTRUSTED_ORIGIN, 503: HealthUnavailable, ...ALWAYS },
      detail: {
        summary: "Readiness: whether backend can serve requests now",
        description: "A probe, not a refusal: it answers its status document in both cases.",
        tags: ["operations"],
      },
    },
    async ({ status }) =>
      (await isReady(probes)) ? { status: "ok" as const } : status(503, { status: "unavailable" as const }),
  );
}
