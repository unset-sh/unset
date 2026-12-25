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
import { createPeopleSearch } from "../modules/search/people.ts";
import {
  MAX_MEDIA_BYTES,
  NO_SEARCH_CAPABILITIES,
  type SearchCapabilitiesPort,
  type SearchMediaPort,
  type WebSearchPort,
} from "../modules/search/contracts.ts";
import type { Stores } from "./stores.ts";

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

export function wireSearch({ config, guard, publicGuard, appview, identity, covers }: Stores) {
  const searxng = config.SEARXNG_URL === undefined ? NO_SEARXNG : searxngAt(new URL(config.SEARXNG_URL).origin, guard);
  return {
    routes: {
      ...searxng,
      searchPeople: createPeopleSearch(appview, identity, covers),
      linkPreview: createLinkPreview({
        guard: publicGuard,
        timeoutMs: 8_000,
        pageBytes: 4 * 1024 * 1024,
        pictureBytes: 10 * 1024 * 1024,
      }),
    },
  };
}
