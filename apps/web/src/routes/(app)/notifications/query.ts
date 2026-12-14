// The notifications page's own query: the filter and, for Unread, when the visit's unread entries began. Dismissing
// returns to the page with both, so Unread still lists what was unread when the member first opened it.
const FILTERS = new Set(["unread", "requests", "people", "communities", "plugins", "security"]);

/** `u`: the sending time of the oldest entry unread when the visit began, as ISO text, or null when absent or bad. */
export function sinceOf(value: string | null): string | null {
  if (value === null || value.length > 40 || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)) return null;
  return Number.isNaN(Date.parse(value)) ? null : value;
}

/** The page to return to after a dismissal, keeping only a known filter and a valid `u`. */
export function returnTo(url: URL): string {
  const kept = new URLSearchParams();
  const filter = url.searchParams.get("f");
  if (filter !== null && FILTERS.has(filter)) kept.set("f", filter);
  const since = sinceOf(url.searchParams.get("u"));
  if (since !== null) kept.set("u", since);
  const query = kept.toString();
  return query === "" ? "/notifications" : `/notifications?${query}`;
}

/** When the oldest entry not yet seen was sent, or null when every entry is seen. */
export function oldestUnseen(entries: readonly { readonly seen: boolean; readonly sentAt: string }[]): string | null {
  return entries.reduce<string | null>(
    (oldest, entry) =>
      entry.seen || (oldest !== null && Date.parse(oldest) <= Date.parse(entry.sentAt)) ? oldest : entry.sentAt,
    null,
  );
}
