// Who may call each route, declared on the route itself. Every route names one of three macros:
// `public: true` (no session), `caller: true` (a session and nothing more) or `authz: { resource, action }` (a session
// the authorizer allows to act on the caller's own resource). Each one also names itself in the route's OpenAPI
// `detail` as `x-authz`, which internal-api.test.ts reads to check that no route skips the question. Reading another
// member's data is decided in the operation: audiences and blocks by their spaces and the graph, levels by `may()`.
import { Elysia } from "elysia";
import type { Did } from "../../domains/identity/index.ts";
import { type Authorizer, principalOf, type ResourceKind, type Resources } from "../../domains/authz/index.ts";
import { problem } from "./problem.ts";

export type AuthzDeps = {
  readonly sessions: { current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null> };
  readonly authorizer: Authorizer;
};

/** A resource kind and one of its actions, always on the caller's own resource (its id is the caller's DID). */
export type Need = {
  [K in ResourceKind]: { readonly resource: K; readonly action: Resources[K]["actions"] };
}[ResourceKind];

export type RouteAuthz = "public" | "caller" | Need;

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

/** Each route of `app` and what it declared, by "METHOD /path"; a route that declared nothing maps to undefined. */
export const routeAuthz = (app: { routes: readonly { method: string; path: string; hooks: unknown }[] }) =>
  Object.fromEntries(
    app.routes.map((route) => {
      const detail = (route.hooks as { detail?: { "x-authz"?: RouteAuthz } }).detail;
      return [`${route.method} ${route.path}`, detail?.["x-authz"]];
    }),
  );
