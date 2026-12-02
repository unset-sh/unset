import type { RouteId, RouteParams } from "$app/types";

/**
 * A route `resolve()` can build with no parameters. Same test SvelteKit uses
 * (`RouteParams` extends `Record<string, never>`). A route such as
 * `/(app)/@[actor=actor]` needs its parameter and is not included.
 *
 * Pass one to `resolve()` as `resolve(route as "/")`: TypeScript relates a union inside `resolve`'s argument tuple to
 * its union of tuples only up to 25 members, and the app has more static routes. Every StaticRoute takes no
 * parameters, as "/" does, so the cast loses nothing.
 */
export type StaticRoute = {
  [R in RouteId]: RouteParams<R> extends Record<string, never> ? R : never;
}[RouteId];
