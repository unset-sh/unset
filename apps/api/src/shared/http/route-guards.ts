// Who may call each route, declared on the route itself. Every route names one of three macros:
// `public: true` (no session), `caller: true` (a session and nothing more) or `authz: { resource, action }` (a session
// the authorizer allows to act on the caller's own resource). The last two also ask for an active member, unless the
// route says why not with `whileInactive`. Each one also names itself in the route's OpenAPI
// `detail` as `x-authz`, which app.test.ts reads to check that no route skips the question. Reading another
// member's data is decided in the operation: audiences and blocks by their spaces and the graph, levels by `may()`.
import { type Context, Elysia } from "elysia";
import type { Did } from "../identity/index.ts";
import { type Authorizer, type Decision, principalOf, type ResourceKind, type Resources } from "../authz/index.ts";
import { problem } from "./problem.ts";

/**
 * The header of a 401 to the first use of a session in another browser than the one it was made for: `unfinished`, so
 * web can tell the visitor that this sign-in did not finish here. The answer itself is any missing session's.
 */
export const SIGN_IN_HEADER = "sign-in";

export type AuthzDeps = {
  readonly sessions: {
    current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null>;
    /** Whether that null is a sign-in that did not finish in this browser; the 401 then says so in a header. */
    unfinished?(headers: Headers): boolean;
  };
  readonly authorizer: Authorizer;
};

/** A resource kind and one of its actions, always on the caller's own resource (its id is the caller's DID). */
export type Need = {
  [K in ResourceKind]: { readonly resource: K; readonly action: Resources[K]["actions"] };
}[ResourceKind];

export type RouteAuthz = "public" | "caller" | Need;

/**
 * Why a route stays open to a member while the host of their account reports it inactive (deactivated, suspended or
 * taken down). The Chat routes ask the member's Chat account themselves.
 */
export type WhileInactive = "own account" | "own page" | "signing in" | "leaving a community" | "chat";
type Exception = { readonly whileInactive: WhileInactive };

/** What only an active member may do: save something of their own. */
const ACTIVE: Need = { resource: "profile", action: "update" };

/** What a route asks for: its own need, and an active member unless it says why not. */
const asked = (need: Need | null, exception: Partial<Exception>): readonly Need[] => [
  ...(need === null ? [] : [need]),
  ...(exception.whileInactive === undefined && need?.action !== ACTIVE.action ? [ACTIVE] : []),
];

/** Every need decided for the member's own resources: one denial denies, and one without a decision is no allow. */
async function decide(authorizer: Authorizer, session: { readonly did: Did }, needs: readonly Need[]) {
  const decisions = await Promise.all(
    needs.map(({ resource, action }) =>
      authorizer.may(principalOf(session), action, { kind: resource, id: session.did }),
    ),
  );
  if (decisions.includes("unavailable")) return "unavailable";
  return decisions.every((decision) => decision === "allow") ? "allow" : "deny";
}

/**
 * Whether the caller is an active member. A public route answers one who is not as a visitor, and a route open to them
 * asks this before the part that gives more than it takes away.
 */
export const isActiveMember = (authorizer: Authorizer, session: { readonly did: Did }): Promise<Decision> =>
  decide(authorizer, session, [ACTIVE]);

/** The fail-closed order: no session (401), then no decision (503), then a denial (403). */
export const authz = ({ sessions, authorizer }: AuthzDeps) => {
  const guard = (policy: RouteAuthz, needs: readonly Need[], { whileInactive }: Partial<Exception>) => ({
    detail: { "x-authz": policy, ...(whileInactive === undefined ? {} : { "x-while-inactive": whileInactive }) },
    async derive({ request, set, status }: Pick<Context, "request" | "set" | "status">) {
      const session = await sessions.current(request.headers);
      if (session === null) {
        if (sessions.unfinished?.(request.headers) === true) set.headers[SIGN_IN_HEADER] = "unfinished";
        return status(401, problem(401, "no_session"));
      }
      const decision = await decide(authorizer, session, needs);
      if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
      if (decision === "deny") return status(403, problem(403, "forbidden"));
      return { session };
    },
  });
  return new Elysia({ name: "authz" }).macro({
    public: { detail: { "x-authz": "public" satisfies RouteAuthz } },
    caller: (allowed: true | Exception) => {
      const exception = allowed === true ? {} : allowed;
      return guard("caller", asked(null, exception), exception);
    },
    authz: ({ whileInactive, ...need }: Need & Partial<Exception>) => {
      const exception = whileInactive === undefined ? {} : { whileInactive };
      return guard(need, asked(need, exception), exception);
    },
  });
};

type Routes = { readonly routes: readonly { method: string; path: string; hooks: unknown }[] };

const declared = <T>(app: Routes, key: string) =>
  Object.fromEntries(
    app.routes.map((route) => {
      const { detail } = route.hooks as { detail?: Readonly<Record<string, T>> };
      return [`${route.method} ${route.path}`, detail?.[key]];
    }),
  );

/** Each route of `app` and what it declared, by "METHOD /path"; a route that declared nothing maps to undefined. */
export const routeAuthz = (app: Routes) => declared<RouteAuthz>(app, "x-authz");

/** Each route of `app` and why it is open to an inactive member, by "METHOD /path"; undefined when it is not. */
export const routeWhileInactive = (app: Routes) => declared<WhileInactive>(app, "x-while-inactive");
