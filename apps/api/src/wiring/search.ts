// Search: the web, its pictures and media through SearXNG, one origin inside the stack, capped at 5 s and 1 MiB, JSON
// only; people from the AppView index; and link previews of the open web.
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import { createLinkPreview } from "../libs/link-preview/index.ts";
import {
  cacheCapabilities,
  createSearchCapabilities,
  createSearchMedia,
  createWebSearch,
  SEARCH_MEDIA_TYPES,
} from "../libs/searxng/index.ts";
import { isStillFound, personOf } from "../modules/search/people.ts";
import {
  MAX_MEDIA_BYTES,
  MAX_PEOPLE,
  NO_SEARCH_CAPABILITIES,
  type PeopleSearchPort,
  type SearchCapabilitiesPort,
  type SearchMediaPort,
  type WebSearchPort,
} from "../modules/search/contracts.ts";
import { within } from "../utils/within.ts";
import type { Stores } from "./stores.ts";

/** How long the results wait for one person's handle: anyone can put a slow host behind theirs. */
const NAME_PATIENCE_MS = 2_000;

type SearxngPorts = {
  readonly searchWeb: WebSearchPort;
  readonly searchCapabilities: SearchCapabilitiesPort;
  readonly searchMedia: SearchMediaPort;
};

const NO_SEARXNG: SearxngPorts = {
  searchWeb: () => Promise.resolve({ ok: false, reason: "unavailable" }),
  searchCapabilities: () => Promise.resolve(NO_SEARCH_CAPABILITIES),
  searchMedia: () => Promise.resolve({ ok: false, reason: "unavailable" }),
};

function searxngAt(origin: string, guard: Stores["guard"]): SearxngPorts {
  const policy = internalPolicy("searxng", [origin]);
  const json = guardedFetch(guard, policy, {
    timeoutMs: 5_000,
    maxBytes: 1024 * 1024,
    accept: ["application/json"],
  });
  const media = guardedFetch(guard, policy, {
    timeoutMs: 5_000,
    maxBytes: MAX_MEDIA_BYTES,
    accept: SEARCH_MEDIA_TYPES,
  });
  return {
    searchWeb: createWebSearch({ origin, fetch: json }),
    searchCapabilities: cacheCapabilities(createSearchCapabilities({ origin, fetch: json }), 60_000),
    searchMedia: createSearchMedia({ origin, fetch: media }),
  };
}

export function wireSearch({ config, guard, publicGuard, appview, identity }: Stores) {
  const searxng = config.SEARXNG_URL === undefined ? NO_SEARXNG : searxngAt(new URL(config.SEARXNG_URL).origin, guard);
  const searchPeople: PeopleSearchPort = async (words, excluded, page, order) => {
    const rows = await appview.people(words, MAX_PEOPLE + 1, excluded, (page - 1) * MAX_PEOPLE, order);
    const people = await Promise.all(
      rows.slice(0, MAX_PEOPLE).map(async (row) => {
        const handle = await within(identity.handleOf(row.did), NAME_PATIENCE_MS, { status: "unavailable" });
        return isStillFound(row, words, handle) ? [personOf(row, handle)] : [];
      }),
    );
    // A page may come out shorter than the index's; `more` still says whether the index has another.
    return { people: people.flat(), more: rows.length > MAX_PEOPLE };
  };
  return {
    routes: {
      ...searxng,
      searchPeople,
      linkPreview: createLinkPreview({
        guard: publicGuard,
        timeoutMs: 8_000,
        pageBytes: 4 * 1024 * 1024,
        pictureBytes: 10 * 1024 * 1024,
      }),
    },
  };
}
