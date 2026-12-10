// Where Try again goes after a failed load: the same page and query, without a form action's `?/name`.
export function retryHref(url: { pathname: string; searchParams: Iterable<[string, string]> }): string {
  const query = new URLSearchParams([...url.searchParams].filter(([key]) => !key.startsWith("/")));
  const search = query.toString();
  return search === "" ? url.pathname : `${url.pathname}?${search}`;
}
