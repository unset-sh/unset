import type { RouteId, RouteParams } from "$app/types";

/**
 * A route `resolve()` can build with no parameters. Same test SvelteKit uses
 * (`RouteParams` extends `Record<string, never>`). A route such as
 * `/(public)/@[actor=actor]` needs its parameter and is not included.
 */
export type StaticRoute = {
  [R in RouteId]: RouteParams<R> extends Record<string, never> ? R : never;
}[RouteId];
