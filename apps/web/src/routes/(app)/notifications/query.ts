// The notifications page's own query: the filter (`f`) and the page of older entries (`older`). Both go to the API, which
// filters before it pages, and a dismissal returns to them.

/** Each filter with its tab. The API knows all but the first, which is none, and Requests, which are read elsewhere. */
export const FILTERS = [
  ["all", "All"],
  ["unread", "Unread"],
  ["requests", "Requests"],
  ["people", "People"],
  ["communities", "Communities"],
  ["plugins", "Plugins"],
  ["security", "Security"],
] as const;
export type Filter = (typeof FILTERS)[number][0];

/** The filter the address names; All for none, or one there is not. */
export const filterOf = (url: URL): Filter => FILTERS.find(([key]) => key === url.searchParams.get("f"))?.[0] ?? "all";

/** Where the API ended a page: a moment in microseconds and an entry's id. */
const CURSOR = /^\d{1,17}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Which entry the listed page comes after; null for the newest page, and for a value the API never gave. */
export function olderOf(url: URL): string | null {
  const older = url.searchParams.get("older");
  return older !== null && CURSOR.test(older) ? older : null;
}

/** The newest page of everything: the only one that stands for the whole inbox, so the only one that acts on all of it. */
export const isWholeInbox = (filter: Filter, older: string | null): boolean => filter === "all" && older === null;

/** The page to return to after a dismissal: the same filter and the same page of it. */
export function returnTo(url: URL): string {
  const kept = new URLSearchParams();
  const filter = filterOf(url);
  if (filter !== "all") kept.set("f", filter);
  const older = olderOf(url);
  if (older !== null) kept.set("older", older);
  const query = kept.toString();
  return query === "" ? "/notifications" : `/notifications?${query}`;
}
