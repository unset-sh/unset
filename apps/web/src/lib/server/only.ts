/**
 * The named fields of an API answer, for page data, action results and JSON the browser gets: a field the API adds later
 * stays on the server until a page names it here, and one it drops or renames fails the type check.
 */
export function only<T extends object, K extends keyof T>(from: T, ...names: readonly K[]): Pick<T, K> {
  const kept: Partial<Pick<T, K>> = {};
  for (const name of names) if (Object.hasOwn(from, name)) kept[name] = from[name];
  return kept as Pick<T, K>;
}
