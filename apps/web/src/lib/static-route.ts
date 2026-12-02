import type { RouteId, RouteParams } from "$app/types";

/**
 * A page `resolve()` can build with no parameters. Same test SvelteKit uses
 * (`RouteParams` extends `Record<string, never>`). A route such as
 * `/(app)/@[actor=actor]` needs its parameter and is not included, nor is a file such as `/robots.txt`, which is
 * never a place to go. TypeScript compares a union against `resolve()`'s overloads only up to 25 members, so files
 * are left out to keep the pages under it.
 */
export type StaticRoute = {
  [R in RouteId]: R extends `${string}.${string}` ? never : RouteParams<R> extends Record<string, never> ? R : never;
}[RouteId];
