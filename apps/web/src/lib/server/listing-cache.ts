// The members robots.txt and the sitemap list, kept for as long as those files say they may be cached. Without it each
// fetch of either file, by anyone, would make the API check every opted-in member with the authorizer and verify each
// handle. One read at a time per kind: requests that arrive while it runs share it. A failed read is not kept, so the
// next request asks again and the files answer 503 meanwhile.
import type { ListedMember, ListingKind } from "./accounts/index.ts";

/** As long as robots.txt and the sitemap are cached (`max-age=300`). */
export const LISTING_TTL_MS = 300_000;

type Entry = { readonly at: number; readonly members: Promise<readonly ListedMember[]> };

export function createListingCache(now: () => number = () => performance.now()) {
  const entries = new Map<ListingKind, Entry>();
  return (kind: ListingKind, read: () => Promise<readonly ListedMember[]>): Promise<readonly ListedMember[]> => {
    const kept = entries.get(kind);
    if (kept !== undefined && now() - kept.at < LISTING_TTL_MS) return kept.members;
    const members = read();
    const entry = { at: now(), members };
    entries.set(kind, entry);
    members.catch(() => {
      if (entries.get(kind) === entry) entries.delete(kind);
    });
    return members;
  };
}

/** The process's one cache, which both files share. */
export const listingCache = createListingCache();
