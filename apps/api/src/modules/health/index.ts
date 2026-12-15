// Readiness: whether the server can serve requests now.
import { Elysia } from "elysia";
import type { Libs } from "../../libs/index.ts";
import { authz, type AuthzDeps } from "../../server/http/route-guards.ts";
import { ALWAYS, UNTRUSTED_ORIGIN } from "../../server/http/problem.ts";
import { HealthOk, HealthUnavailable } from "./model.ts";
import { isReady } from "./service.ts";

export type HealthDeps = AuthzDeps & { readonly libs: Pick<Libs, "db" | "authDatabase" | "openfga" | "valkey"> };

export function healthRoutes({ sessions, authorizer, libs }: HealthDeps) {
  return new Elysia({ name: "health" })
    .use(libs.db)
    .use(libs.authDatabase)
    .use(libs.openfga)
    .use(libs.valkey)
    .use(authz({ sessions, authorizer }))
    .get(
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
      async ({ db, authDatabase, openfga, valkey, status }) =>
        (await isReady({ db, authDatabase, openfga, valkey }))
          ? { status: "ok" as const }
          : status(503, { status: "unavailable" as const }),
    );
}
