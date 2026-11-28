// Readiness: whether the server can serve requests now.
import { Elysia } from "elysia";
import { ALWAYS, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import { HealthOk, HealthUnavailable } from "./model.ts";

export type HealthDeps = {
  /** True when every dependency a request needs can be reached now. Never throws. */
  readonly ready: () => Promise<boolean>;
};

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const HEALTH_ACCESS = { "GET /health": "public" } as const;

export function healthRoutes({ ready }: HealthDeps) {
  return new Elysia({ name: "health" }).get(
    "/health",
    {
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
