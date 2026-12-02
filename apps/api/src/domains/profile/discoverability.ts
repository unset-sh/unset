// A member's "Search and AI" choices (Undefined6799/unset ADR 0062, rewritten for this API): may search engines list
// their public page, may the named AI search crawlers show it, and an optional title and description for search
// results. Both switches start off; no stored row is the same as all off. The choices count only while the member's
// page is public (visibility.ts): a page for signed-in members or for its owner is never listed, and the stored
// choices are kept for when it is public again. They are app data (packages/db `discoverability`), not a PDS record:
// they say how unset.sh serves the page to crawlers, not who may read it, and an override title written to the public
// record would be public before the member opted in.
import type { Decision } from "../authz/index.ts";
import type { Did, HandleVerdict } from "../identity/index.ts";
import { isPlainName, isPlainText } from "./member-text.ts";
import type { Visibility } from "./visibility.ts";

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
 * constraints agree. 70 keeps a title within what search results show; 200, a description.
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
 * The choices as the member sent them: each text trimmed, absent or blank for none, one line of printable text. The
 * title is shown as a name in search results, so it also refuses the invisible and bidirectional characters a name
 * does (member-text.ts `isPlainName`).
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
 * The public page's search presence for one viewer's read. Only a public page counts. Search engines on drops the
 * page's noindex. The override is published once the member opted into either kind of listing, never before.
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
 * At most this many members per listing. The sitemap protocol allows 50,000 URLs in one file
 * (https://www.sitemaps.org/protocol.html). robots.txt keeps 10,000 Allow lines, and web keeps them within 450 KiB,
 * under the 500 KiB RFC 9309 section 2.5 says a crawler must read (https://www.rfc-editor.org/rfc/rfc9309.html).
 */
export const LISTING_CAPS: Readonly<Record<ListingKind, number>> = { "search-engines": 50_000, "ai-search": 10_000 };

/** A listed member: their DID, and their handle when it verifies both ways (the page's address then uses it). */
export type ListedMember = { readonly did: Did; readonly handle?: string };

export type DiscoverabilityStore = {
  /** The member's choices; all off when they have none. Throws when the database cannot answer. */
  get(did: Did): Promise<Discoverability>;
  /** Replaces the member's choices in one statement; all off deletes them. */
  save(did: Did, value: Discoverability): Promise<void>;
  /** Up to `limit` members who turned `kind` on, in a stable order. */
  optedIn(kind: ListingKind, limit: number): Promise<readonly Did[]>;
};

export type DiscoverabilityOptions = {
  readonly store: DiscoverabilityStore;
  /**
   * Records the level the member's page holds now with the authorizer (operations.ts `sync`); false when it could not.
   * A member who never chose a level has no viewer tuples, so the listing would not see their page as public.
   */
  readonly recordPageLevel: (did: Did) => Promise<boolean>;
  /**
   * Whether anyone, signed out, may read the member's page: the authorizer's answer for an anonymous `read`, which
   * holds only when the member's page is public (packages/authz model `public_viewer`).
   */
  readonly readableBySignedOut: (did: Did) => Promise<Decision>;
  /** The member's handle verdict (identity/verify-handle.ts), cached there. Never throws. */
  readonly handleOf: (did: Did) => Promise<HandleVerdict>;
};

/** How many members' checks the listing runs at once, so a long list neither waits in line nor floods OpenFGA. */
const CHECKS_AT_ONCE = 16;

export function createDiscoverability(options: DiscoverabilityOptions) {
  const { store } = options;
  return {
    get: (did: Did): Promise<Discoverability> => store.get(did),

    /**
     * Saves the member's choices. Turning a listing on first records the page's level with the authorizer, so a
     * failure there saves nothing and the member can try again.
     */
    async save(
      did: Did,
      raw: Parameters<typeof parseDiscoverability>[0],
    ): Promise<
      | { readonly ok: true; readonly value: Discoverability }
      | ({ readonly ok: false; readonly reason: "field_refused" } & DiscoverabilityRefusal)
      | { readonly ok: false; readonly reason: "authorization_unavailable" }
    > {
      const parsed = parseDiscoverability(raw);
      if (!parsed.ok) return { ok: false, reason: "field_refused", field: parsed.field, code: parsed.code };
      const { value } = parsed;
      if ((value.searchEngines || value.aiSearch) && !(await options.recordPageLevel(did))) {
        return { ok: false, reason: "authorization_unavailable" };
      }
      await store.save(did, value);
      return { ok: true, value };
    },

    /**
     * The members whose page is public and who turned `kind` on, capped (LISTING_CAPS), each with the handle their page
     * is addressed by when it verifies. A member whose handle cannot be checked right now is left out until it can, so
     * no listing names an address that may belong to someone else. A decision the authorizer cannot give fails the
     * whole listing: web then answers robots.txt with 503, which RFC 9309 section 2.3.1.4 tells crawlers to read as
     * disallow everything.
     */
    async listed(
      kind: ListingKind,
    ): Promise<
      | { readonly ok: true; readonly members: readonly ListedMember[] }
      | { readonly ok: false; readonly reason: "authorization_unavailable" }
    > {
      const dids = await store.optedIn(kind, LISTING_CAPS[kind]);
      const members: ListedMember[] = [];
      for (let start = 0; start < dids.length; start += CHECKS_AT_ONCE) {
        const group = dids.slice(start, start + CHECKS_AT_ONCE);
        const checked = await Promise.all(
          group.map(async (did) => {
            const [decision, verdict] = await Promise.all([options.readableBySignedOut(did), options.handleOf(did)]);
            return { did, decision, verdict };
          }),
        );
        for (const { did, decision, verdict } of checked) {
          if (decision === "unavailable") return { ok: false, reason: "authorization_unavailable" };
          if (decision === "deny" || verdict.status === "unavailable") continue;
          members.push(verdict.status === "verified" ? { did, handle: verdict.handle } : { did });
        }
      }
      return { ok: true, members };
    },
  };
}

export type DiscoverabilityOperations = ReturnType<typeof createDiscoverability>;
