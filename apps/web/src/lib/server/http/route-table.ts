// Every route's policy, gathered at build time from the policy.ts beside each route (policy.ts says why). A route with
// no policy.ts is refused (fail closed), and src/gate.test.ts checks every route folder has one.
import type { RoutePolicy } from "./policy.ts";

// `exhaustive` so dot folders (/.well-known) are searched too (Vite 8 import.meta.glob).
const files = import.meta.glob<{ policy: RoutePolicy }>("/src/routes/**/policy.ts", { eager: true, exhaustive: true });

/** "/src/routes/(app)/profile/policy.ts" → "/(app)/profile", as SvelteKit names the route (groups included); the routes root → "/". */
export function routeIdOf(file: string): string {
  const id = file.slice("/src/routes".length, -"/policy.ts".length);
  return id === "" ? "/" : id;
}

export const ROUTES: Readonly<Record<string, RoutePolicy>> = Object.freeze(
  Object.fromEntries(Object.entries(files).map(([file, mod]) => [routeIdOf(file), mod.policy])),
);

/**
 * A path no route matches (a 404): it still passes the host check and the default limit, and runs no script. It reads
 * the session, so a signed-in member's 404 shows their own bar and theme rather than a visitor's Sign in.
 */
export const UNMATCHED: RoutePolicy = { group: "public", limit: "default", session: "optional" };

/** The policy of a request's route: the route's row, UNMATCHED for no route, undefined for a route with no row. */
export function policyOf(routeId: string | null): RoutePolicy | undefined {
  return routeId === null ? UNMATCHED : ROUTES[routeId];
}
