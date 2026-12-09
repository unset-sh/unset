import type { resolve } from "$app/paths";
import type { RouteId, RouteParams } from "$app/types";

/** A page `resolve()` can build with no parameters (SvelteKit's `RouteParams` extends `Record<string, never>`); routes needing a parameter and files such as `/robots.txt` are not included. */
export type StaticRoute = {
  [R in RouteId]: R extends `${string}.${string}` ? never : RouteParams<R> extends Record<string, never> ? R : never;
}[RouteId];

/** `resolve`'s arguments for any StaticRoute: `resolve(...staticRoute(route))`. TypeScript checks a union against resolve's per-route tuples only up to 25 routes. */
export const staticRoute = (route: StaticRoute) => [route] as Parameters<typeof resolve>;
