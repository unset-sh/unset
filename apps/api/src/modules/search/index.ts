// Web search and people search for a signed-in member. A session is all either needs; no resource is asked of the
// authorizer. A query is never logged.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/http/route-guards.ts";
import { ALWAYS, problem } from "../../server/http/problem.ts";
import {
  PeopleQuery,
  PeopleResults,
  SearchCapabilities,
  SearchMedia,
  SearchMediaQuery,
  SearchRefused,
  WebResults,
  WebSearchQuery,
} from "./model.ts";
import {
  isSearchEngineSelection,
  MAX_PEOPLE_PAGE,
  type PeopleSearchPort,
  type PictureLinkPort,
  type SearchCapabilitiesPort,
  type SearchMediaPort,
  type WebSearchPort,
} from "./contracts.ts";
import type { GraphPort } from "../graph/contracts.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

export type SearchDeps = AuthzDeps & {
  readonly searchWeb: WebSearchPort;
  readonly searchCapabilities: SearchCapabilitiesPort;
  readonly searchMedia: SearchMediaPort;
  readonly searchPeople: PeopleSearchPort;
  /** Absent where the picture proxy is not set up: results then carry no proxied pictures. */
  readonly pictureLink?: PictureLinkPort;
  readonly graph: Pick<GraphPort, "hidden" | "safety">;
};

export function searchRoutes({
  sessions,
  searchWeb,
  searchCapabilities,
  searchMedia,
  searchPeople,
  pictureLink,
  graph,
  authorizer,
}: SearchDeps) {
  // Blocks that cannot be read count as a block, as a profile read treats them.
  const blockedBy = async (owner: string, viewer: Did): Promise<boolean> => {
    const did = parseDid(owner);
    if (did === null) return true;
    const read = await graph.safety(did, viewer).catch(() => null);
    return read?.ok !== true || read.value.blocked;
  };
  const unblocked = async <P extends { readonly did: string }>(people: readonly P[], viewer: Did) => {
    const blocked = await Promise.all(
      people.map(async (person) => person.did !== viewer && (await blockedBy(person.did, viewer))),
    );
    return people.filter((_, at) => !blocked[at]);
  };
  const proxied = (source: string | undefined, size: "thumb" | "full") =>
    source === undefined || pictureLink === undefined ? null : pictureLink(source, size);
  return new Elysia({ name: "search" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/search/capabilities",
      {
        caller: true,
        response: { 200: SearchCapabilities, 401: SearchRefused[401], 403: SearchRefused[403], ...ALWAYS },
        detail: { summary: "Available search categories and filters", tags: ["search"] },
      },
      async () => {
        const found = await searchCapabilities();
        return {
          ...found,
          categories: [...found.categories],
          languages: [...found.languages],
          freshness: [...found.freshness],
          safeSearch: [...found.safeSearch],
          engines: found.engines.map((engine) => ({
            ...engine,
            categories: [...engine.categories],
            languages: [...engine.languages],
          })),
        };
      },
    )
    .get(
      "/search/media",
      {
        caller: true,
        query: SearchMediaQuery,
        response: {
          200: SearchMedia,
          401: SearchRefused[401],
          403: SearchRefused[403],
          503: SearchRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Read a signed search image",
          description:
            "A native signed image path from a search result. Returns bounded raster bytes, with x-image-content-type naming their MIME type.",
          tags: ["search"],
        },
      },
      async ({ query, set, status }) => {
        const found = await searchMedia(query.path);
        if (!found.ok) return status(503, problem(503, "search_unavailable"));
        set.headers["content-type"] = "application/octet-stream";
        set.headers["x-image-content-type"] = found.contentType;
        set.headers["cache-control"] = "private, no-store";
        set.headers["x-content-type-options"] = "nosniff";
        return found.bytes.slice().buffer;
      },
    )
    .get(
      "/search/web",
      {
        caller: true,
        query: WebSearchQuery,
        response: {
          200: WebResults,
          401: SearchRefused[401],
          403: SearchRefused[403],
          503: SearchRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Search the web",
          description:
            "Up to 10 results for `q`, optional advertised `category`, and `page` (1–100), for a signed-in member. " +
            "Optional language (default or an advertised tag), freshness (anytime/day/week/month/year), and safeSearch (0/1/2) preserve native defaults when omitted. Unsupported choices return invalid_request. " +
            "Optional engines is a comma-separated list of 1–500 unique advertised names in the selected category. Omitted uses instance-default sources in that category, excluding unavailable sources; date filters require support in the selected sources. " +
            "Typed SearXNG !engine/!category and :language shortcuts retain upstream precedence over these options. " +
            "Each `url` is http or https. Signed media paths may be relayed through /search/media; original image URLs are destinations only. " +
            "`thumbnailPicture` and `previewPicture`, when present, are paths on web's origin served by Unset's picture proxy for a day. `partial` means some sources failed; no total page count is known. " +
            "`search_unavailable` when the search provider is off, down or too slow.",
          tags: ["search"],
        },
      },
      async ({ query, status }) => {
        const capabilities = await searchCapabilities();
        if (capabilities.categories.length === 0) return status(503, problem(503, "search_unavailable"));
        const category = query.category ?? "web";
        const engines = query.engines?.split(",");
        const categoryEngines = capabilities.engines.filter(
          (engine) => engine.available && engine.categories.includes(category),
        );
        if (
          engines !== undefined &&
          (!isSearchEngineSelection(engines) ||
            engines.some((name) => !categoryEngines.some((engine) => engine.name === name)))
        )
          return status(422, problem(422, "invalid_request"));
        const selectedEngines =
          engines === undefined
            ? categoryEngines.filter((engine) => engine.defaultEnabled)
            : categoryEngines.filter((engine) => engines.includes(engine.name));
        if (
          selectedEngines.length === 0 ||
          !capabilities.categories.includes(category) ||
          (query.language !== undefined &&
            query.language !== "default" &&
            !capabilities.languages.includes(query.language)) ||
          (query.freshness !== undefined &&
            query.freshness !== "anytime" &&
            !selectedEngines.some((engine) => engine.freshness))
        )
          return status(422, problem(422, "invalid_request"));
        const found = await searchWeb(query.q, query.page ?? 1, category, {
          ...(query.language !== undefined ? { language: query.language } : {}),
          ...(query.freshness !== undefined ? { freshness: query.freshness } : {}),
          ...(query.safeSearch !== undefined ? { safeSearch: query.safeSearch } : {}),
          ...(engines !== undefined
            ? { engines }
            : capabilities.engines.some(
                  (engine) => !engine.available && engine.defaultEnabled && engine.categories.includes(category),
                )
              ? { engines: selectedEngines.map((engine) => engine.name) }
              : {}),
        });
        if (!found.ok) return status(503, problem(503, "search_unavailable"));
        return {
          data: found.results.map((result) => {
            const thumbnailPicture = proxied(result.thumbnailUrl, "thumb");
            const previewPicture = proxied(result.imageUrl, "full");
            return {
              ...result,
              engines: [...result.engines],
              ...(thumbnailPicture === null ? {} : { thumbnailPicture }),
              ...(previewPicture === null ? {} : { previewPicture }),
            };
          }),
          partial: found.partial,
        };
      },
    )
    .get(
      "/search/people",
      {
        public: true,
        query: PeopleQuery,
        response: {
          200: PeopleResults,
          403: SearchRefused[403],
          503: SearchRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Find people on Unset",
          description:
            "Up to 24 members whose handle, display name or description holds `q`, handle prefixes first; without `q`, " +
            "everyone. Then by `order`: `updated` (the default), the latest profile edits; `joined`, the newest profiles by " +
            "the `createdAt` they record, a future or malformed one last. Every active member with an unset profile whose main " +
            "page someone else may see; a page kept to its owner (owner-only, only-me or a level unset does not know) " +
            "leaves its member out. Only the public name, description and avatar are shown. Drawn from the AppView's index of public records, " +
            "so a profile not indexed yet is missing. `avatar` is the chosen picture's CID. Public: a signed-out " +
            "visitor may browse it. For a signed-in caller, people they blocked or muted are left out, and so is anyone " +
            "who blocked them or whose blocks cannot be read, so a page may hold fewer than 24. `cursor` " +
            "names the next page while there is one (at most 50). `search_unavailable` when the index, or the " +
            "caller's blocks and mutes, cannot be read.",
          tags: ["search"],
        },
      },
      async ({ request, query, status }) => {
        const viewer = await sessions.current(request.headers);
        let excluded: string[] = [];
        if (viewer !== null) {
          const hidden = await graph.hidden(viewer.did);
          // Fails closed: without the caller's blocks, a blocked account could be shown.
          if (!hidden.ok) return status(503, problem(503, "search_unavailable"));
          excluded = [...hidden.value.blocked, ...hidden.value.muted];
        }
        const page = Number(query.cursor ?? "1");
        if (page > MAX_PEOPLE_PAGE) return { data: [] };
        const found = await searchPeople(query.q ?? null, excluded, page, query.order ?? "updated").catch(() => null);
        if (found === null) return status(503, problem(503, "search_unavailable"));
        const next = found.more && page < MAX_PEOPLE_PAGE ? { cursor: String(page + 1) } : {};
        const people = viewer === null ? found.people : await unblocked(found.people, viewer.did);
        return { data: people.map((person) => ({ ...person })), ...next };
      },
    );
}
