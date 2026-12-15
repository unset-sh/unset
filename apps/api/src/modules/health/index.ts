// Readiness: whether the server can serve requests now.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/http/route-guards.ts";
import { ALWAYS, UNTRUSTED_ORIGIN } from "../../server/http/problem.ts";
import { HealthOk, HealthUnavailable } from "./model.ts";

export type HealthDeps = AuthzDeps & {
  /** True when every dependency a request needs can be reached now. Never throws. */
  readonly ready: () => Promise<boolean>;
};

export function healthRoutes({ ready, sessions, authorizer }: HealthDeps) {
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
      (await ready()) ? { status: "ok" as const } : status(503, { status: "unavailable" as const }),
  );
}
