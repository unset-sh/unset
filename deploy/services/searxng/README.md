# Search with SearXNG

SearXNG retrieves and ranks results for Unset’s search categories. The API reaches it on the private `search` network; browsers use authenticated Unset routes. [Compose](compose.yaml) pins `2026.12.1-21ec6283b` by digest and publishes no port.

## Categories and paging

[Settings](settings.yml) load the engine catalog bundled with the pinned SearXNG image rather than retaining a fixed list. The tabs cover Web (`general`), Images, Videos, News, Maps (`map`), Music, IT, Science, Files, Social (`social media`) and Other. The existing Brave and Mojeek overrides remain; other engines keep their upstream defaults.

Native `/config` lists loaded engines that the request may access. Its `enabled` field means enabled by default, not whether an engine is usable: a loaded engine with `enabled: false` can be selected explicitly. Engines marked inactive, missing required configuration, or failing setup are omitted by SearXNG’s [engine loader](https://github.com/searxng/searxng/blob/21ec6283b/searx/engines/__init__.py). This does not provision API keys, Tor, or credentials, and a loaded engine is not a guarantee of upstream availability.

The application uses this runtime catalog and preserves the distinction between default sources and opt-in sources. The existing `/config` hook adds only the registered engine’s non-secret `engine_type`; non-`online` types remain visible as unsupported because Unset currently renders link results, not SearXNG’s specialised answer formats. Native shortcuts, paging, language, SafeSearch and date support describe each source; these capabilities are not promises that every source accepts every filter. For example, DuckDuckGo’s additional categories support paging, while Brave’s media engines do not. An engine failure can produce partial results; it does not establish that no matches exist.

The [API adapter](../../../apps/api/src/libs/searxng/index.ts) calls native `/search?format=json` with the category and page, or an explicit source selection. It validates result links, attribution and optional metadata. Search requests use a 5-second deadline and a 1 MiB response limit.

## Filter a search

The authenticated API accepts optional `language`, `freshness`, `safeSearch` and `engines` query fields. `engines` is a comma-separated list of canonical names advertised by the runtime catalog for the selected category. An explicit source selection is sent without the native `categories` parameter, because SearXNG otherwise combines the two selections. One search asks at most 12 engines, as many as the largest category (Other) has by default. The API refuses a longer list, and [a plugin](extension/unset_engine_limit.py) keeps the first 12 when the query itself names engines or categories (`!name`, `!category`), since only SearXNG knows that list. Web counts the engines each search asks, and 12 for a query with a `!` ([policies.ts](../../../apps/web/src/lib/server/http/limits/policies.ts)). Language is `default` or an advertised instance language tag. Freshness is `anytime`, `day`, `week`, `month` or `year`; SafeSearch is `0` (Off), `1` (Moderate) or `2` (Strict). Omitted filters leave native defaults untouched. Explicit `default` and `anytime` omit the native language and time-range parameters; explicit SafeSearch `0` is sent as `safesearch=0`.

Capabilities intersect loaded engine language and region tags with the instance’s `search.languages` allowlist, exposed by the existing plugin’s `/config` hook. They include the instance’s `safe_search` default and each loaded engine’s default selection, shortcut, paging, language, freshness and SafeSearch support. Invalid values and unadvertised languages return `422 invalid_request` before a search request reaches SearXNG.

A freshness filter causes SearXNG to skip engines without time-range support. The API refuses that filter when no selected source in the chosen category supports it; partial support uses fewer sources. Language and SafeSearch behaviour varies by engine, so advertised support does not guarantee that every result satisfies a filter. Retrieval and ranking remain SearXNG’s responsibility.

Personal defaults live in Unset’s private `sh.unset.preferences/self` record, in its `search` section, not in SearXNG cookies. Web resolves explicit URL options before saved defaults; the default-language choice leaves the instance’s language unchanged. A record without a choice uses Moderate SafeSearch, while malformed present values read as Strict. A preference read failure stops the search with a recoverable error. Saved enabled/disabled source overrides apply to the runtime defaults; a per-search source selection takes precedence. Disabled overrides win if a stored record contains a source in both lists. The API search adapter remains independent of preference storage.

## What its log keeps

When an engine refuses a request, SearXNG logs the whole address, with what was searched for in it, and has no setting against that. [A plugin](extension/unset_private_log.py) shortens every address in the log to its host, those in tracebacks included. Smokescreen's log also names hosts only.

## Image previews behind Smokescreen

`SEARXNG_IMAGE_PROXY` is `true` and `settings.yml` sets `image_proxy: true`: result pictures load through SearXNG's native `/image` proxy, relayed on Unset's own origin, so the browser never fetches a picture from the site that hosts it and search pages keep `img-src 'self'`. A result SearXNG cannot serve shows no picture.

This is safe only because SearXNG has no route out of its own. It sits on `search` (the API) and `searxng-proxy` (`internal: true`), and `outgoing.proxies` sends every request (engines, pictures, each redirect hop) through [Smokescreen](../smokescreen/README.md), which refuses loopback, private, link-local, CGNAT and reserved addresses after resolving the name itself. Never give SearXNG another network with a route out, or turn the image proxy on where that limit is missing.

[The JSON plugin](extension/unset_json_images.py) uses SearXNG’s supported `post_search` hook. When the server setting is enabled, it replaces existing image fields with URLs from native `image_proxify`; it adds no fetcher or signing implementation. Its `/config` response header reports whether the server setting permits media. Native JSON output does not otherwise apply image proxying.

The browser requests `/search/media`, which relays through the authenticated API to SearXNG’s native `/image?url=…&h=…`. SearXNG verifies its own signature and fetches the image. The API accepts only that endpoint, caps actual response bytes at 5 MiB and checks JPEG, PNG, GIF or WebP signatures and media types. The web response uses `private, no-store` and `nosniff`. Original image destinations remain separate links; remote favicons are not loaded.

The native signature proves that SearXNG signed the URL; it does not protect against private destinations or redirects. The startup command creates the native secret in memory and never shares it with the API or browser. Restarting SearXNG invalidates previous signed image links; rerunning the search obtains new ones.

## Verify changes locally

From the repository root, with workspace dependencies installed, run the focused checks:

```sh
python3 -m unittest discover -s deploy/services/searxng -p 'test_*.py'
bun test apps/api/src/libs/searxng/index.test.ts
bun run --cwd apps/api typecheck
bun run --cwd apps/web check
```

The Python tests exercise the plugin with synthetic native interfaces, including the disabled gate. The adapter tests exercise category translation, capability discovery and image validation. These checks do not prove engine availability, container startup or outbound isolation. On an explicitly authorised instance, verify the loaded catalog, enabled and opt-in sources, category results, a second page, partial failure and both media states. Verify private and redirect targets are refused before enabling media; do not expose SearXNG publicly for these checks.

The native contracts are pinned in [webapp.py](https://github.com/searxng/searxng/blob/21ec6283b/searx/webapp.py) and [webutils.py](https://github.com/searxng/searxng/blob/21ec6283b/searx/webutils.py). Follow the [deployment guide](../../README.md) for environment configuration and rollout.
