// Search: the web, its pictures and media through SearXNG, one origin inside the stack, capped at 5 s and 1 MiB, JSON
// only; people from the AppView index; and link previews of the open web.
import { guardedFetch, internalPolicy } from "../adapters/egress/index.ts";
import { createLinkPreview } from "../adapters/link-preview/index.ts";
import {
  cacheCapabilities,
  createSearchCapabilities,
  createSearchMedia,
  createWebSearch,
  SEARCH_MEDIA_TYPES,
} from "../adapters/searxng/index.ts";
import { ONCE_LINK_S, pictureLink } from "../domains/picture-proxy/link.ts";
import { personOf } from "../domains/profile/people.ts";
import {
  MAX_MEDIA_BYTES,
  MAX_PEOPLE,
  NO_SEARCH_CAPABILITIES,
  type PeopleSearchPort,
  type SearchCapabilitiesPort,
  type SearchMediaPort,
  type WebSearchPort,
} from "../modules/search/contracts.ts";
import type { Stores } from "./stores.ts";

export function wireSearch({ config, guard, publicGuard, appview }: Stores) {
  const searxng = config.SEARXNG_URL === undefined ? undefined : new URL(config.SEARXNG_URL).origin;
  const searchWeb: WebSearchPort =
    searxng === undefined
      ? () => Promise.resolve({ ok: false, reason: "unavailable" })
      : createWebSearch({
          origin: searxng,
          fetch: guardedFetch(guard, internalPolicy("searxng", [searxng]), {
            timeoutMs: 5_000,
            maxBytes: 1024 * 1024,
            accept: ["application/json"],
          }),
        });
  const searchCapabilities: SearchCapabilitiesPort =
    searxng === undefined
      ? () => Promise.resolve(NO_SEARCH_CAPABILITIES)
      : cacheCapabilities(
          createSearchCapabilities({
            origin: searxng,
            fetch: guardedFetch(guard, internalPolicy("searxng", [searxng]), {
              timeoutMs: 5000,
              maxBytes: 1024 * 1024,
              accept: ["application/json"],
            }),
          }),
          60_000,
        );
  const searchMedia: SearchMediaPort =
    searxng === undefined
      ? () => Promise.resolve({ ok: false, reason: "unavailable" })
      : createSearchMedia({
          origin: searxng,
          fetch: guardedFetch(guard, internalPolicy("searxng", [searxng]), {
            timeoutMs: 5000,
            maxBytes: MAX_MEDIA_BYTES,
            accept: SEARCH_MEDIA_TYPES,
          }),
        });
  // Search pictures go through the picture proxy (domains/picture-proxy) when it is set up, on links that last a day.
  const proxyKey = config.PICTURE_PROXY_KEY;
  const pictureLinkKey = proxyKey === undefined ? undefined : new Uint8Array(Buffer.from(proxyKey.reveal()));
  const searchPictureLink =
    pictureLinkKey === undefined
      ? undefined
      : (source: string, size: "thumb" | "full") =>
          pictureLink(pictureLinkKey, {
            source,
            size,
            kept: false,
            expires: Math.floor(Date.now() / 1000) + ONCE_LINK_S,
          });
  const searchPeople: PeopleSearchPort = async (words, excluded, page, order) => {
    const rows = await appview.people(words, MAX_PEOPLE + 1, excluded, (page - 1) * MAX_PEOPLE, order);
    return {
      people: rows.slice(0, MAX_PEOPLE).map(personOf),
      more: rows.length > MAX_PEOPLE,
    };
  };
  return {
    routes: {
      searchWeb,
      searchCapabilities,
      searchMedia,
      searchPeople,
      linkPreview: createLinkPreview({
        guard: publicGuard,
        timeoutMs: 8_000,
        pageBytes: 4 * 1024 * 1024,
        pictureBytes: 10 * 1024 * 1024,
      }),
      ...(searchPictureLink === undefined ? {} : { pictureLink: searchPictureLink }),
    },
  };
}
