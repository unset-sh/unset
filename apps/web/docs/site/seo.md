---
title: "Adding public page metadata"
description: "How public pages supply metadata, search consent and a sharing image."
weight: 30
type: docs
params:
  doc_kind: guide
---

Every new public route supplies its SEO data in its server load, after checking that the content may be shown.
The shared component renders metadata in the initial HTML. Private routes keep their existing page titles and
receive `noindex` by default.

## Add a public page

1. Render useful content, a descriptive H1 and ordinary navigation links on the server. Return an actual 404 for
   missing content and preserve authorization, publication and removal rules.
2. Pass a `PublicPage` to `publicPageSeo` in `src/lib/server/seo.ts`, with the validated server configuration.
   Supply a canonical local `path`, visible `title` and `description`, and explicit `searchVisible` consent.
   Add `sharingDescription` only when a shared link should say something else than the search description, as the
   homepage does; its words are in `src/lib/homepage-text.ts` ([the homepage](running.md#the-app-shell)).
   The launch setting and this consent must both permit indexing. Queries and fragments are not canonical paths.
3. Return `{ seo }` from the load and set `locals.searchVisible = seo.indexable`. Add `search: true` to the route's
   row in `src/lib/server/http/routes.ts` only when the route is intended for public search. The hook also requires a successful HTML response;
   a missing flag, error or data request remains excluded. See `src/routes/+page.server.ts` for the current example.
4. Include eligible canonical pages in the sitemap using the same `isSearchVisible` predicate. `PUBLIC_PAGES`
   contains the fixed homepage; `src/lib/server/crawlers.ts` adds the members' pages from the API's listing of
   public pages whose members opted in (Settings › Privacy › Search and AI). Dynamic content must be queried from
   authorized public records; do not enumerate account routes or assume a public page permits search listing. The
   member page (`src/routes/(app)/@[actor=actor]`) is the example of content-level consent: its load takes
   `searchVisible` and the search title and description from the API's `search` answer.
5. Add response tests to `src/seo.test.ts` for listing off/on, private or removed content, canonical variants,
   error statuses, metadata and image availability. After installing the workspace dependencies at the repository
   root, run `bun run check` and `bun run test` from `apps/web`.

## Choose a sharing image

Omit `image` to use the fixed Unset card. Its source is `packages/brand/logo/unset-link-card.png` in this workspace;
web serves a copy at `/sharing/unset.png` so its public URL stays stable. `static/sharing/source.json` records the
workspace source path, hash and asset licence. `scripts/sharing.bun.test.ts` compares the served copy with that source
and checks its hash and dimensions. Update the brand asset and its web copy together.

For a specialised card, supply a publicly served local image path, alternative text, width and height. Rendering
owns templates drawn from profile, post and article data; web must not create a second renderer. Supply only
authorized public data to its public API, serve the successful PNG at a stable URL, and omit `image` after a typed
render failure to use the standard card. Cache identity must include the supplied input, options and renderer
version; visibility and removal checks must also apply to image requests. Public image responses need their own
explicit indexing policy; the current server exception covers only the fixed brand card.

Public profile pages (`/@<handle>`) exist and set their metadata through `publicPageSeo`, but the web app does not
call `packages/rendering` yet, so they share the standard card. Rendering already uses the workspace brand, and this
metadata contract accepts its image URLs.

## Describe the visible content

The homepage emits only accurate `WebSite` data. Future pages can supply `structuredData`; the component serializes
it safely as JSON-LD. Use the matching schema and actual visible fields: `ProfilePage` for a public creator,
`Article` or `BlogPosting` for an article, and `DiscussionForumPosting` for a genuine discussion. A community
collection links to its public entries. Do not invent dates, replies, counts, ratings or content to qualify for a
search feature. Blog feeds, communities and their schemas arrive with those features. Public profiles emit no `ProfilePage`
JSON-LD yet.

Google selects result presentation. Markup establishes eligibility, not a guaranteed result or ranking. Read its
[structured data policies](https://developers.google.com/search/docs/appearance/structured-data/sd-policies),
[profile guidance](https://developers.google.com/search/docs/appearance/structured-data/profile-page),
[article guidance](https://developers.google.com/search/docs/appearance/structured-data/article),
[discussion guidance](https://developers.google.com/search/docs/appearance/structured-data/discussion-forum) and
[image indexing controls](https://developers.google.com/search/docs/crawling-indexing/prevent-images-on-your-page).
