// The links that open and close a ConfirmAction's question with no script: the same page with or without `confirm`.

type PageUrl = Pick<URL, "pathname" | "search">;

/** This page with `?confirm=<key>`, keeping its other query parameters. */
export function confirmHref(url: PageUrl, key: string): string {
  const query = new URLSearchParams(url.search);
  query.set("confirm", key);
  return `${url.pathname}?${query}`;
}

/** This page without `confirm`. */
export function withoutConfirm(url: PageUrl): string {
  const query = new URLSearchParams(url.search);
  query.delete("confirm");
  const rest = query.toString();
  return rest === "" ? url.pathname : `${url.pathname}?${rest}`;
}
