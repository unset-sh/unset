import type { resolve } from "$app/paths";
import type { RouteId, RouteParams } from "$app/types";

/**
 * A page `resolve()` can build with no parameters. Same test SvelteKit uses
 * (`RouteParams` extends `Record<string, never>`). A route such as
 * `/(app)/@[actor=actor]` needs its parameter and is not included, nor is a file such as `/robots.txt`, which is
 * never a place to go.
 */
export type StaticRoute = {
  [R in RouteId]: R extends `${string}.${string}` ? never : RouteParams<R> extends Record<string, never> ? R : never;
}[RouteId];

/**
 * `resolve`'s arguments for any StaticRoute: `resolve(...staticRoute(route))`. TypeScript checks a union argument
 * against resolve's one-tuple-per-route parameters only up to 25 routes, and the app has more pages than that, so a
 * StaticRoute variable is refused although each member is accepted on its own.
 */
export const staticRoute = (route: StaticRoute) => [route] as Parameters<typeof resolve>;
