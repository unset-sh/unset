// A member's "Search and AI" choices: whether search engines may list their public page, whether the named AI search
// crawlers may show it, and an optional title and description. Both switches start off. They count only while the page
// is public (visibility.ts), and are app data (packages/db `discoverability`), not a PDS record.
import type { AccountUser, Did, HandleVerdict } from "../../../shared/identity/index.ts";
import { isPlainName, isPlainText } from "../../../shared/records/member-text.ts";
import type { Visibility } from "../../../shared/documents/visibility.ts";

export type Discoverability = {
  readonly searchEngines: boolean;
  readonly aiSearch: boolean;
  /** Empty for none: the page uses the member's name. */
  readonly title: string;
  /** Empty for none: the page uses the member's description. */
  readonly description: string;
};

export const DISCOVERABILITY_OFF: Discoverability = {
  searchEngines: false,
  aiSearch: false,
  title: "",
  description: "",
};

/**
 * The overrides' lengths in code points, as Postgres's `char_length` counts them, so this check and the table's CHECK
 * agree.
 */
export const DISCOVERABILITY_LIMITS = { title: 70, description: 200 } as const;

export type DiscoverabilityField = keyof typeof DISCOVERABILITY_LIMITS;
export type DiscoverabilityRefusal = {
  readonly field: DiscoverabilityField;
  readonly code: "text_invalid" | "text_too_long";
};

/** Saving this deletes the stored row: nothing is kept that says nothing. */
export const isAllOff = (value: Discoverability): boolean =>
  !value.searchEngines && !value.aiSearch && value.title === "" && value.description === "";

/**
 * The choices as the member sent them: each text trimmed, blank for none, one line of printable text; the title also
 * refuses the invisible and bidirectional characters a name does (member-text.ts `isPlainName`).
 */
export function parseDiscoverability(raw: {
  readonly searchEngines: boolean;
  readonly aiSearch: boolean;
  readonly title?: string;
  readonly description?: string;
}): { readonly ok: true; readonly value: Discoverability } | ({ readonly ok: false } & DiscoverabilityRefusal) {
  const texts = { title: "", description: "" };
  for (const field of ["title", "description"] as const) {
    const value = (raw[field] ?? "").trim();
    const plain = field === "title" ? isPlainName(value) : isPlainText(value, false);
    if (!plain) return { ok: false, field, code: "text_invalid" };
    if ([...value].length > DISCOVERABILITY_LIMITS[field]) return { ok: false, field, code: "text_too_long" };
    texts[field] = value;
  }
  return { ok: true, value: { searchEngines: raw.searchEngines, aiSearch: raw.aiSearch, ...texts } };
}

/** What the public page publishes for search: whether it may be indexed, and the member's override when it applies. */
export type SearchPresence = {
  readonly indexable: boolean;
  readonly title?: string;
  readonly description?: string;
};

/**
 * The public page's search presence for one viewer's read: only a public page counts, and the override is published
 * once the member opted into either listing.
 */
export function searchPresence(visibility: Visibility, choices: Discoverability): SearchPresence {
  if (visibility !== "public") return { indexable: false };
  const optedIn = choices.searchEngines || choices.aiSearch;
  return {
    indexable: choices.searchEngines,
    ...(optedIn && choices.title !== "" ? { title: choices.title } : {}),
    ...(optedIn && choices.description !== "" ? { description: choices.description } : {}),
  };
}

/** Which listing: the sitemap (search engines) or robots.txt's per-page Allow lines (AI search). */
export type ListingKind = "search-engines" | "ai-search";

/**
 * At most this many members per listing: the sitemap protocol allows 50,000 URLs per file, and robots.txt keeps 10,000
 * Allow lines, within 450 KiB (RFC 9309 section 2.5 asks crawlers to read 500 KiB).
 */
export const LISTING_CAPS: Readonly<Record<ListingKind, number>> = { "search-engines": 50_000, "ai-search": 10_000 };

/** A listed member: their DID, and their handle when it verifies both ways (the page's address then uses it). */
export type ListedMember = { readonly did: Did; readonly handle?: string };

export type DiscoverabilityStore = {
  /** The member's choices; all off when they have none. Throws when the database cannot answer. */
  get(did: Did): Promise<Discoverability>;
  /**
   * Replaces the member's choices in one statement; all off deletes them. Throws once the account of `who` is being
   * deleted or is another user's.
   */
  save(who: AccountUser, value: Discoverability): Promise<void>;
  /** Up to `limit` members who turned `kind` on, in a stable order. */
  optedIn(kind: ListingKind, limit: number): Promise<readonly Did[]>;
};

export type DiscoverabilityOptions = {
  readonly store: DiscoverabilityStore;
  /**
   * The level the member's main page holds in their public repo, read as a signed-out visitor reads it (public-page.ts
   * `publicPage`), or undefined when the repo could not be read.
   */
  readonly pageVisibility: (did: Did) => Promise<Visibility | undefined>;
  /** Whether the member has a profile record: without one their page answers 404, whatever its level. Never throws. */
  readonly hasProfile: (did: Did) => Promise<"yes" | "no" | "unknown">;
  /** Those whose public page a signed-out visitor may read (authz/public-page.ts). Never throws. */
  readonly openToVisitors: (dids: readonly Did[]) => Promise<ReadonlySet<Did>>;
  /** The member's handle verdict (libs/atproto/identity.ts), cached there. Never throws. */
  readonly handleOf: (did: Did) => Promise<HandleVerdict>;
};

/** How many members' checks the listing runs at once. */
const CHECKS_AT_ONCE = 16;

export function createDiscoverability(options: DiscoverabilityOptions) {
  const { store } = options;
  return {
    get: (did: Did): Promise<Discoverability> => store.get(did),

    /** Saves the member's choices, or names the field it refused. */
    async save(
      who: AccountUser,
      raw: Parameters<typeof parseDiscoverability>[0],
    ): Promise<
      | { readonly ok: true; readonly value: Discoverability }
      | ({ readonly ok: false; readonly reason: "field_refused" } & DiscoverabilityRefusal)
    > {
      const parsed = parseDiscoverability(raw);
      if (!parsed.ok) return { ok: false, reason: "field_refused", field: parsed.field, code: parsed.code };
      await store.save(who, parsed.value);
      return { ok: true, value: parsed.value };
    },

    /**
     * The members with a profile whose page is public in their own repo and open to a visitor, and who turned `kind` on,
     * capped (LISTING_CAPS), with the handle their page is addressed by when it verifies, else by DID. A member whose repo
     * or permission cannot be checked now, or whose handle nobody could check for an hour, is left out.
     */
    async listed(kind: ListingKind): Promise<readonly ListedMember[]> {
      const dids = await store.optedIn(kind, LISTING_CAPS[kind]);
      const members: ListedMember[] = [];
      for (let start = 0; start < dids.length; start += CHECKS_AT_ONCE) {
        const group = dids.slice(start, start + CHECKS_AT_ONCE);
        const checked = await Promise.all(
          group.map(async (did) => {
            const [visibility, verdict] = await Promise.all([options.pageVisibility(did), options.handleOf(did)]);
            const isPage = visibility === "public" && (await options.hasProfile(did)) === "yes";
            return { did, isPage, verdict };
          }),
        );
        const listable = checked.filter(({ isPage, verdict }) => isPage && verdict.status !== "unavailable");
        const open = await options.openToVisitors(listable.map(({ did }) => did));
        for (const { did, verdict } of listable) {
          if (!open.has(did)) continue;
          members.push(verdict.status === "verified" ? { did, handle: verdict.handle } : { did });
        }
      }
      return members;
    },
  };
}

export type DiscoverabilityOperations = ReturnType<typeof createDiscoverability>;
