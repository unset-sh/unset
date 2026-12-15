// Who may call each route, declared on the route itself. Every route names one of four macros:
// `public: true` (no session), `caller: true` (a session and nothing more), `authz: { resource, action }` (a session
// the authorizer allows to act on the caller's own resource) or `worker: true` (the plugin worker's session token, from
// `workerAuthz`; no member session). Each one also names itself in the route's OpenAPI
// `detail` as `x-authz`, which internal-api.test.ts reads to check that no route skips the question. Reading another
// member's data is decided in the operation: audiences and blocks by their spaces and the graph, levels by `may()`.
import { Elysia } from "elysia";
import type { Did } from "../../domains/identity/index.ts";
import { type Authorizer, principalOf, type ResourceKind, type Resources } from "../../domains/authz/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { problem } from "./problem.ts";

export type AuthzDeps = {
  readonly sessions: { current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null> };
  readonly authorizer: Authorizer;
};

/** A resource kind and one of its actions, always on the caller's own resource (its id is the caller's DID). */
export type Need = {
  [K in ResourceKind]: { readonly resource: K; readonly action: Resources[K]["actions"] };
}[ResourceKind];

export type RouteAuthz = "public" | "caller" | "worker" | Need;

/** The fail-closed order: no session (401), then no decision (503), then a denial (403). */
export const authz = ({ sessions, authorizer }: AuthzDeps) =>
  new Elysia({ name: "authz" }).macro({
    public: { detail: { "x-authz": "public" satisfies RouteAuthz } },
    caller: {
      detail: { "x-authz": "caller" satisfies RouteAuthz },
      async derive({ request, status }) {
        const session = await sessions.current(request.headers);
        if (session === null) return status(401, problem(401, "no_session"));
        return { session };
      },
    },
    authz: (need: Need) => ({
      detail: { "x-authz": need satisfies RouteAuthz },
      async derive({ request, status }) {
        const session = await sessions.current(request.headers);
        if (session === null) return status(401, problem(401, "no_session"));
        const decision = await authorizer.may(principalOf(session), need.action, {
          kind: need.resource,
          id: session.did,
        });
        if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (decision === "deny") return status(403, problem(403, "forbidden"));
        return { session };
      },
    }),
  });

/** Whether a token is a live plugin worker session (domains/plugins/worker-session.ts `WorkerSessions.check`). */
export type CheckWorker = (token: string) => Promise<"ok" | "refused" | "unavailable">;

const BEARER = /^Bearer (\S+)$/;

/**
 * `worker: true`: a bearer token the plugin worker's session opened, refused (401) unless live, and 503 when the token
 * store cannot answer. Undefined `check` is a deployment with no plugin worker: every such route is off (503).
 */
export const workerAuthz = (check: CheckWorker | undefined, log?: Logger) =>
  new Elysia({ name: "worker-authz" }).macro({
    worker: {
      detail: { "x-authz": "worker" satisfies RouteAuthz },
      async derive({ request, status }) {
        if (check === undefined) return status(503, problem(503, "plugin_worker_off"));
        const token = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
        const verdict =
          token === undefined
            ? "refused"
            : await check(token).catch(() => {
                log?.warn("plugin.worker_check_failed", { reason: "store" });
                return "unavailable" as const;
              });
        if (verdict === "unavailable") return status(503, problem(503, "plugin_worker_unavailable"));
        if (verdict === "refused") return status(401, problem(401, "worker_refused"));
        return {};
      },
    },
  });

/** Each route of `app` and what it declared, by "METHOD /path"; a route that declared nothing maps to undefined. */
export const routeAuthz = (app: { routes: readonly { method: string; path: string; hooks: unknown }[] }) =>
  Object.fromEntries(
    app.routes.map((route) => {
      const detail = (route.hooks as { detail?: { "x-authz"?: RouteAuthz } }).detail;
      return [`${route.method} ${route.path}`, detail?.["x-authz"]];
    }),
  );
