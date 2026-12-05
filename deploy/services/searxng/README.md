# Search with SearXNG

SearXNG retrieves and ranks results for Unset’s Web, Images, Videos and News searches. The API reaches it on the private `search` network; browsers use authenticated Unset routes. [Compose](compose.yaml) pins `2026.12.1-21ec6283b` by digest and publishes no port.

## Categories and paging

[Settings](settings.yml) retain DuckDuckGo, Brave, Mojeek and Wikipedia for Web, plus DuckDuckGo and Brave’s native Images, Videos and News engines. The API maps Web to SearXNG’s `general` category and discovers available categories from enabled engines in `/config`. DuckDuckGo’s additional categories support paging; Brave’s media engines do not, so subsequent pages can have fewer sources. An engine failure can produce partial results; it does not establish that no matches exist.

The [API adapter](../../../apps/api/src/adapters/searxng/index.ts) calls native `/search?format=json` with the category and page. It validates result links, attribution and optional metadata. Search requests use a 5-second deadline and a 1 MiB response limit.

## Filter a search

The authenticated API accepts optional `language`, `freshness` and `safeSearch` query fields. Language is `default` or an advertised instance language tag. Freshness is `anytime`, `day`, `month` or `year`; SafeSearch is `0` (Off), `1` (Moderate) or `2` (Strict). Omitted filters leave native defaults untouched. Explicit `default` and `anytime` omit the native language and time-range parameters; explicit SafeSearch `0` is sent as `safesearch=0`.

Capabilities intersect enabled engine language and region tags with the instance’s `search.languages` allowlist, exposed by the existing plugin’s `/config` hook. They include the instance’s `safe_search` default and each enabled engine’s language, freshness and SafeSearch support. Invalid values and unadvertised languages return `422 invalid_request` before a search request reaches SearXNG.

A freshness filter causes SearXNG to skip engines without time-range support. The API refuses that filter when no engine in the chosen category supports it; partial support uses fewer sources. Language and SafeSearch behaviour varies by engine, so advertised support does not guarantee that every result satisfies a filter. Retrieval and ranking remain SearXNG’s responsibility.

Personal defaults live in Unset’s existing private `sh.unset.actor.preferences/self` record, not in SearXNG cookies. Web resolves explicit URL options before saved defaults; the default-language choice leaves the instance’s language unchanged. Legacy records use Moderate SafeSearch, while malformed present values read as Strict. A preference read failure stops the search with a recoverable error. The API search adapter remains independent of preference storage.

## Enable image previews only after outbound isolation

`SEARXNG_IMAGE_PROXY` defaults to `false`. Categories and original destination links remain available, but Unset does not automatically load images from remote sites. The checked-in Docker `egress` network does **not** enforce public-only outbound access.

Before setting `SEARXNG_IMAGE_PROXY=true`, enforce and verify an outbound policy for SearXNG that rejects loopback, private, link-local and reserved destinations, including DNS resolutions and redirect targets. This protection must cover the connection SearXNG actually opens. No such enforcement is configured by this service definition. Keep the setting false until that prerequisite is met; deployment remains a separate operation.

[The JSON plugin](unset_json_images.py) uses SearXNG’s supported `post_search` hook. When the server setting is enabled, it replaces existing image fields with URLs from native `image_proxify`; it adds no fetcher or signing implementation. Its `/config` response header reports whether the server setting permits media. Native JSON output does not otherwise apply image proxying.

The browser requests `/search/media`, which relays through the authenticated API to SearXNG’s native `/image?url=…&h=…`. SearXNG verifies its own signature and fetches the image. The API accepts only that endpoint, caps actual response bytes at 5 MiB and checks JPEG, PNG, GIF or WebP signatures and media types. The web response uses `private, no-store` and `nosniff`. Original image destinations remain separate links; remote favicons are not loaded.

The native signature proves that SearXNG signed the URL; it does not protect against private destinations or redirects. The startup command creates the native secret in memory and never shares it with the API or browser. Restarting SearXNG invalidates previous signed image links; rerunning the search obtains new ones.

## Verify changes locally

From the repository root, with workspace dependencies installed, run the focused checks:

```sh
python3 -m unittest discover -s deploy/services/searxng -p 'test_*.py'
bun test apps/api/src/adapters/searxng/index.test.ts
bun run --cwd apps/api typecheck
bun run --cwd apps/api app-types
bun run --cwd apps/web check
```

The Python tests exercise the plugin with synthetic native interfaces, including the disabled gate. The adapter tests exercise category translation, capability discovery and image validation. These checks do not prove engine availability, container startup or outbound isolation. On an explicitly authorised instance, verify all four categories, a second page, partial failure and both media states. Verify private and redirect targets are refused before enabling media; do not expose SearXNG publicly for these checks.

The native contracts are pinned in [webapp.py](https://github.com/searxng/searxng/blob/21ec6283b/searx/webapp.py) and [webutils.py](https://github.com/searxng/searxng/blob/21ec6283b/searx/webutils.py). Follow the [deployment guide](../../README.md) for environment configuration and rollout.
