---
title: "Running the web server"
description: "How the web process starts, the settings it reads and what it does with every request."
weight: 20
type: docs
params:
  doc_kind: guide
---

The web process is SvelteKit's adapter-node build, served by `server.ts` on Bun. From `apps/web`, after
`bun install --frozen-lockfile` at the repository root and with the settings below supplied:

```sh
bun run prerequisites
bun run build
bun server.ts
```

`prerequisites` generates what web imports from the other workspace packages. Without it, a fresh checkout's build fails
with `Could not resolve '@unset-sh/ui/...'`. Run it again when one of those packages changes.

Settings come from the environment. They are declared to SvelteKit in `src/env.ts`
([environment variables](https://svelte.dev/docs/kit/environment-variables)) from the fields in
`src/lib/server/config/web.ts`, and app code reads them from `$app/env/private`. SvelteKit checks each one when the app
starts; the rules across settings run right after. Before that, `server.ts` reads the same fields with the loader every
app uses. A missing or invalid setting stops the process with exit code 78 and a `config.invalid` line for each one,
which names the setting (`BACKEND_TLS_KEY` for a bad `BACKEND_TLS_KEY_FILE`), never its value. An `UNSET_*` variable web
does not read is named in a `config.unknown_keys` line, and web starts. While SvelteKit builds,
no setting is read, so the build needs no runtime values and never sees a secret.

| Setting                 | Required         | What it is                                                                                                                                                                                                                                                                                |
| ----------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNSET_ENV`             | yes              | `dev`, `test` or `prod`. Plain `http:` origins are allowed only in `dev`.                                                                                                                                                                                                                 |
| `UNSET_SERVICE`         | yes              | Always `web`.                                                                                                                                                                                                                                                                             |
| `UNSET_COMMIT`          | yes              | The full commit the image was built from. All zeros is allowed only in `dev`.                                                                                                                                                                                                             |
| `LISTEN_HOST`           | no               | Literal IPv4 or IPv6 address to bind. Default `127.0.0.1`; the container image explicitly sets `0.0.0.0`. Hostnames, ports and IPv6 zone identifiers are refused.                                                                                                                         |
| `LISTEN_PORT`           | yes              | The port to listen on, 1024 to 65535.                                                                                                                                                                                                                                                     |
| `ORIGIN`                | yes              | The site's public origin, such as `https://unset.sh`. adapter-node reads it too, for the request URL and SvelteKit's Origin check.                                                                                                                                                        |
| `HTTP_ALLOWED_HOSTS`    | yes              | Comma-separated hosts the server answers for. It must include the public origin's host. A leading dot (`.example.sh`) allows exactly one label below it.                                                                                                                                  |
| `TRUSTED_PROXY_MODE`    | yes              | `header` only when the network admits forwarded claims exclusively from the trusted edge; `socket` ignores all forwarded address headers.                                                                                                                                                 |
| `TRUSTED_PROXY_HEADER`  | in `header` mode | The one header the edge sets, such as `x-forwarded-for`.                                                                                                                                                                                                                                  |
| `TRUSTED_PROXY_CIDRS`   | in `header` mode | The edge's addresses, as CIDRs.                                                                                                                                                                                                                                                           |
| `TRUSTED_PROXY_HOPS`    | no               | How many trusted proxies append to the header. Default 1.                                                                                                                                                                                                                                 |
| `REQUEST_DEADLINE_MS`   | no               | How long a request may run, 5000 to 60000. Default 30000.                                                                                                                                                                                                                                 |
| `SHUTDOWN_GRACE_MS`     | no               | How long requests in flight may finish after SIGTERM. Default 20000.                                                                                                                                                                                                                      |
| `RATE_LIMIT_MAX_KEYS`   | no               | Rate-limit buckets held at once. Default 100000.                                                                                                                                                                                                                                          |
| `SEARCH_LISTING`        | no               | `off` (the default) puts `noindex` on every response and blocks crawling. `on` permits only explicitly eligible public pages and the default brand sharing image.                                                                                                                         |
| `PRIVACY_CONTACT`       | no               | The privacy contact the legal pages name: an email address or an `https:` link. Unset, they say "not published yet".                                                                                                                                                                      |
| `SUPPORT_CONTACT`       | no               | The support contact the legal pages name, in the same form.                                                                                                                                                                                                                               |
| `BACKEND_URL`           | yes              | Backend's internal API as an origin, reached on the private network only. The browser never calls it. Outside `dev` and `test` it must be `https:`, and web shows its client certificate (mutual TLS); plain `http:`, such as `http://backend:3000`, is allowed only in `dev` and `test`. |
| `BACKEND_TLS_CERT_FILE` | with `https:`    | A file holding web's client certificate (PEM), `web.crt`.                                                                                                                                                                                                                                 |
| `BACKEND_TLS_KEY_FILE`  | with `https:`    | A file holding that certificate's private key (PEM), `web.key`.                                                                                                                                                                                                                           |
| `BACKEND_TLS_CA_FILE`   | with `https:`    | A file holding the CA that signed backend's certificate (PEM), `server-ca.crt`. Web trusts only this CA for backend.                                                                                                                                                                      |
| `VALKEY_URL`            | no               | The Valkey server every copy of web shares its per-address and per-member rate limits through, such as `rediss://valkey:6379`, with no credentials in it. Unset, each process limits from its own memory. Outside `dev` and `test` it must be `rediss:` (TLS).                            |
| `VALKEY_PASSWORD_FILE`  | with Valkey      | A file holding Valkey's password, 32 bytes or more.                                                                                                                                                                                                                                       |
| `RATE_LIMIT_KEY_FILE`   | with Valkey      | A file holding 32 random bytes or more, the same for every copy: the copies derive the day's bucket names from it, so no name holds an address or a DID.                                                                                                                                  |
| `VALKEY_TLS_CA_FILE`    | no               | With `rediss:`, the CA that signed Valkey's certificate (PEM). Unset, the public CAs.                                                                                                                                                                                                     |
| `VALKEY_TIMEOUT_MS`     | no               | How long to wait for Valkey, 10 to 2000. Default 250.                                                                                                                                                                                                                                     |

[docs/env/web.md](../../../../docs/env/web.md) is generated from the same fields and lists every setting with its default,
also those this table leaves out. All three certificate settings are set or none is: a partial set refuses to start.
Each environment has certificates of its own; its folder in [`deploy/`](../../../../deploy/README.md) says how they are made.

## OAuth discovery on HTTPS

For an HTTPS deployment, API's `WEB_ORIGIN` must match web's `ORIGIN`, without a nondefault port. Alex mounts
a private ES256 JSON Web Key Set into API and sets `ATPROTO_OAUTH_KEYSET_FILE` to its path. Every key must have a
unique `kid`, and at least one key must currently permit signing. API validates the keyset before listening; a
missing, invalid or unusable keyset stops startup. Web never receives the private file. Development and tests may
still use `http://127.0.0.1:<port>` without a signing keyset.

Web serves `/oauth-client-metadata.json` as public JSON, forwarding API's authoritative registration document over
the existing internal mutual TLS connection. Its inline `jwks` contains public signing keys; there is no separate
JWKS endpoint. For example, an origin of `https://staging.unset.sh` advertises
`https://staging.unset.sh/oauth-client-metadata.json` as its client ID and `https://staging.unset.sh/auth/callback`
as its browser callback. If API cannot answer, discovery returns 503 with `Cache-Control: no-store`.

The [AT Protocol OAuth specification](https://atproto.com/specs/oauth#client-id-metadata-document) requires an
authorization server to fetch client metadata without authentication or redirects. A front door such as Pangolin
must therefore allow anonymous `GET` requests to the exact `/oauth-client-metadata.json` path. This is separate
from `/auth/callback`, which the signing-in browser visits and may reach through an existing front-door session.
After deployment, an anonymous fetch must return 200, `application/json`, the exact public client ID and public
keys only. The built-server tests in `src/sign-in.test.ts` exercise this forwarding and its failure response;
deployment checks must also exercise the front door.

## Why adapter-node on Bun

Web runs on Bun but builds with `@sveltejs/adapter-node`, not `@sveltejs/adapter-bun`. This is a deliberate choice,
reviewed on 2026-11-25 against adapter-bun 1.0.1 and its guide (SvelteKit docs "Bun servers", sveltejs/kit at
`@sveltejs/adapter-bun@1.0.1`), not a leftover.

adapter-node documents a [custom server](https://svelte.dev/docs/kit/adapter-node#Custom-server): its build exports a
`handler` that `server.ts` passes to `node:http`. `server.ts` keeps only what no SvelteKit hook can do:

- Check the settings before the handler loads, and exit 78 when one is wrong.
- Give adapter-node its body cap (`BODY_SIZE_LIMIT`, read when the handler loads): the largest route's `maxBody`,
  which the route table owns.
- Set the security headers every response carries and check the host, before the handler, so static files (which
  adapter-node serves before any hook) and SvelteKit's own refusals get them too.
- Pass agents' protocol calls past SvelteKit (`src/lib/server/agents/lane.ts`): SvelteKit's Origin check runs before
  `handle`, and a token request is a form post without an Origin. These paths never reach SvelteKit: without the
  handler for them they answer 503. An agent that leaves stops its call to the API.
- Log what it answers itself and the refusals SvelteKit sends before the hook.
- Find the build's stylesheet for the gate's refusal page, which only the build's manifest names.
- Listen, and on SIGTERM drain: `/health` answers 503, in-flight requests finish within `SHUTDOWN_GRACE_MS`, then the
  services' close steps run.

Everything else lives on the SvelteKit side. The `init` hook builds the services (`src/lib/server/compose.ts`),
Valkey's shared rate-limit store included. Headers that depend on the route (CSP, indexing, caching) are set in the
`handle` hook, which also answers a page's conditional GET itself so its 304 keeps every header of the 200. The hook
puts the request id and the step times on `event.locals` and writes the log line; code that is not handed the event reads
them through SvelteKit's `getRequestEvent` (`src/lib/server/request.ts`).

adapter-bun has no such entry point. Its generated server owns `Bun.serve`'s `fetch` and `routes`, and immutable
files are answered by Bun's static routes before any code runs, so those responses would carry no CSP, `nosniff` or
host check, and `src/gate.test.ts` would fail. Its drain also stops the listener before it tells the app, so `/health`
could not report 503 while draining, and its settings (`PORT`, `SHUTDOWN_TIMEOUT`, `ADDRESS_HEADER`) would replace
checks this server already makes at start. What it would add, Bun's
native listener and file serving, does not need fixing today.

Look again when adapter-bun exports a handler or a hook that runs for every response, files included.

## What every request gets

- A host check. A request for a host that is not allowed gets 421, and one with no host gets 400. `/health` is
  exempt, so the container probe always reaches it.
- Security headers on every response, files and refusals included: a Content-Security-Policy, `nosniff`,
  `same-origin` referrer and cross-origin policies, `DENY` framing and HSTS (`HSTS_MAX_AGE_S`,
  `HSTS_INCLUDE_SUBDOMAINS`, `HSTS_PRELOAD`; one day with subdomains and no preload unless set).
- A rate limit per client address and a site-wide ceiling. In `socket` mode the site-wide and per-member limits
  remain, and forwarded addresses are not client keys. Sign-in (`POST /login` and `GET /auth/callback`) is limited per
  browser by the `__Host-login_attempt` cookie, with the shared sign-in ceiling as a backstop. Web mints that cookie
  when the sign-in form is opened (`GET /login`, which counts against the page limit, and a new cookie against a
  site-wide `loginKey` limit below the sign-in ceiling), so a person already holds a key when they submit it. A sign-in step with no valid cookie is refused with 403 `login.attempt_missing` before
  the limiter runs, so cookieless requests spend nothing from the sign-in budget and cannot make other visitors wait.
  The cookie proves a browser came to the form, not who it is: a script can fetch the form for a new cookie each
  time up to `loginKey`, so in `socket` mode the sign-in ceiling stays shared and the per-client edge limit is the edge's job (see
  `deploy/environments/staging/traefik/README.md`). With
  `VALKEY_URL` set, the per-address, per-member and per-sign-in-client limits are shared by every copy of web, and
  each copy keeps its own site-wide ceiling. When Valkey does not answer, each copy limits from its own memory until
  it does, and logs `ratelimit.shared_unavailable` at most once a minute. A connection that stops answering is replaced,
  so limits are shared again within seconds of Valkey's return.
- A picture upload (`POST /me/images`, and a draft from the member's pictures) passes the client address and the
  browser's user agent on to the API as `client-address` and `user-agent` (the address only in `header` mode, where
  the edge names it). The API keeps them only in the sealed
  evidence package of an upload that matches known abuse (`apps/api/docs/domains.md`); nothing else stores them.
- Only `GET`, `HEAD` and `POST`. A `POST` must be a form, from the site's own origin, to a route that takes a body,
  with a declared length within that route's limit.
- A deadline, `REQUEST_DEADLINE_MS` unless the route has its own, counted from the first rate limit. Past it the visitor
  gets 503; for a `POST` it says that nobody knows yet whether it went through, since the API may still finish it. The
  calls to the API made for the request stop then, and also when the browser goes away first, which is
  logged with the status 499. A session read cut short this way never signs anyone out.
- A connection ends 5 seconds after the answer when the rest of the request's body has not arrived by then, and 10 to 12
  seconds after it began when its headers have not (`server.ts`).
- What a page can be drawn without, such as the bell or the viewer's follow, gets 8 seconds of that (`src/lib/server/extras.ts`).
  The API stops waiting for a signed-in reader's extra cards on a public page 15 seconds after the request began, also
  when the page changed and is read again, and answers with what a visitor sees. The 15 seconds do not limit the reads a
  visitor waits for too. With every optional read silent the page takes about 23 seconds, so those have about 7.
- One log line per response the hook handles, one per response `server.ts` answers itself (a host refusal as
  `/unrouted`, an agent's call by its path), and one for a refusal SvelteKit sends before the hook (its Origin check's
  403, as `/unrouted`). It names the route template, the method, the status, the time until the response's headers
  and the request id, which every other line of the request and its backend calls carry too. It never holds the path,
  a query, an address or an account. Files get no line.
- Browser errors. An error no page handled in the browser (`hooks.client.ts`: the `handleError` hook and the window's
  `error` and `unhandledrejection` events) is sent to `POST /client-errors` with `sendBeacon`, at most five a page
  load, as a form of exactly `route` (the SvelteKit route id), `kind` (the error's class) and `status` (the page's
  status, or 0 outside a navigation). Its message and the URL are never sent. The route takes at most 512 bytes, refuses
  an unknown route id, a kind that is not one word or any other field with 400, logs `client.error` and answers 204.
  Its limit, `clientErrors`, is 10 a minute for one address under a site-wide ceiling; in `socket` mode only the
  ceiling applies.
- Step times. The route limit, the session read, the member's limit, every call to backend (named after the account
  method, such as `notifications` or `chat-count`) and the page's own render (`resolve`) are timed. The response
  carries them as a `Server-Timing` header (`session;dur=42.1`), so a browser's network panel shows them, and the log
  line as `steps` (`session=42,notifications=30`). Steps can overlap, since loads call backend side by side.
- No repeated reads on Home. The page hands the profile it read to the setup check (`src/lib/server/setup.ts`), and the
  shell and the setup check share one chat setup read, kept on that request's `event.locals`.

Each route has one row in `src/lib/server/http/routes.ts`, keyed by its SvelteKit route id (`event.route.id`), which
`handle` reads before any load, action or endpoint runs. The row names the route's group, session, rate limit and body
limit (`maxBody`); the table's type lists every page and endpoint route Kit generates, so a new route without a row
fails the type check. `routes.test.ts` compares the table with `route-access.json`, so an intended policy
change updates both, and the diff shows the change in access. Layout loads are not used for this: they run beside page loads rather than before them, and
`+server.ts` endpoints never run them. `server.ts` sets the adapter's body cap to the largest route limit; there is no separate
environment setting for a default body limit. A route without a policy is refused. A page whose route reads the session is sent `private, no-store`, because
what it shows can differ for each browser. A public profile is no exception, so a page its member closes is gone for
everyone at the next request.

## The app shell

The homepage, `/`, sits outside the app shell and depends on who asks:

| Who asks                                      | What they get                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A visitor without a session                   | The public page (`src/routes/visitor-welcome.svelte`): a headline, a sentence, **Sign in** to `/login`, and links to GitHub and the privacy notice. It has no form. |
| A signed-in member                            | `src/routes/member-welcome.svelte`, with a link to `/home` and the Appearance buttons.                                                                              |
| A browser with a session cookie, the API down | The error page with 503, since nothing can say whose the session is.                                                                                                |

The visitor's page asks the API for nothing, so it shows while the API is down. With no saved preference, both pages
follow the device’s light or dark theme.

The visitor's headline and sentence are a placeholder and may change. They live in `src/lib/homepage-text.ts`, with
the search description; the title is made from the headline. Change them there: the page, its metadata and the tests
read that file. The member's page has its own words, in its component.

The mountains (`src/lib/components/welcome/mountains/`) are stills of the design's dot pattern, drawn in brand's ink on
a transparent ground: one file per theme for phones, and two sizes per theme for wider screens.

Pages under `src/routes/(app)/`, including `/home`, share one layout: a top bar that stays in place while the page
scrolls, and a row of tabs at the top of the content area that scrolls away with it. A visitor sees the menu, search and Sign in. A
member also sees Create, Messages, Notifications and an account menu with Sign out. Notifications is the inbox:
the bell lists the newest entries and its count, and **Notifications** opens `/notifications`, where a visit marks
what it showed as seen. A new sign-in is told to the member's other browsers; the browser that signed in does not
see that alert and cannot dismiss it. What a browser asked for itself, such as deleting the account, it shows a day later, as
new and first in the list, whatever it marked as seen meanwhile. Dismissing one, the ticked ones, or all of the listed entries (and any older
than the newest listed) removes them. Entries are deleted 30 days after they were sent. Controls for features that do
not exist yet are drawn disabled and marked "coming soon". Search opens a command palette (`/`, which the search bar shows, Ctrl+K or Cmd+K).
It lists pages to go to and commands to run in one flat list. Members can open each settings page directly, choose
Dark, Light or System theme, and sign out. Bits UI Command supplies its default scored search, selection and keyboard
navigation; labels and keywords are searchable. Group prefixes (`/` or `>`) and paths such as `/settings/profile`
are not supported search syntax, and there are no nested command menus. For a member, any search also offers **Find
people named …**, which opens Explore (`/explore`): every active member with an unset profile whose handle or display
name holds the words, drawn from the AppView's index and showing only the profile's public name, avatar and
description; with no words it lists the latest profile edits, 24 to a page with Previous and Next links. Explore is open to
signed-out visitors too; for a member, people they blocked or muted are left out. It stays `noindex` and out of the
sitemap, since it lists members who did not let search engines list their pages. After three letters and a pause the palette also
lists the first people it finds, from that index. **Search the web for …** opens `/search`; typed words are sent to the
web search only when the member picks it. A live suggestion that the gate refuses or redirects (a session that ended,
an email not confirmed) shows a line in the palette and never leaves the page. Searching posts is coming soon; without script, the
search buttons open a panel that says search is coming. The shell's pages run SvelteKit's browser script under the app's strict
Content-Security-Policy; the menus themselves are native popovers. Sign-in, the sign-in callback, sign-out and
`/health` sit outside the shell, and run no script.

The [search results page](<../../src/routes/(app)/search/+page.svelte>) keeps the submitted query, category and page in the URL. Enter or the search button submits; editing or clearing the field makes no provider request. **Web**, **Images**, **Videos** and **News** replace the shell’s usual navigation row when the configured instance enables them. Results show the source, linked title, excerpt and **Found via** engine names and local logos when supplied. Each text result’s options menu opens **Result details** with its supplied author, date, excerpt and source link.

**Previous page** and **Next page** preserve the query and category; Next requests another page without promising more results or a total page count. A partial source failure keeps usable results and offers **Retry**. A failed new search keeps earlier results labelled with their original query, category and page. A valid empty response shows no matches; provider failures do not. The [search load function](<../../src/routes/(app)/search/+page.server.ts>) uses the existing authenticated API boundary for capability discovery and retrieval.

**Filters** opens Language, Date and SafeSearch controls. Changing a control does not search until **Apply filters** submits. The URL records the effective choices, so reload, back/forward, category changes and pagination preserve them. A new query or applied filter starts at page one. Removing an active-filter chip resets that option; **Clear filters** restores the default language, Anytime and Moderate without saving preferences.

Language choices come from the configured instance. Date offers Anytime, Past day, Past month and Past year where supported; a category without supporting engines disables date restrictions. The panel describes source limitations, and freshness restrictions use only supporting engines. SafeSearch offers Off, Moderate and Strict. Options explicitly present in the URL override personal defaults; the default-language choice leaves language selection to the instance. Invalid or unavailable filters show a recoverable error. Empty results offer a clear-filters action when filters differ from the neutral choices, and previous-result labels include the filters that produced them.

**Settings → Search** saves the default category, language, freshness and SafeSearch through the existing `GET/PATCH /me/preferences` boundary. The API keeps these four fields in the `search` section of the member’s private `sh.unset.preferences/self` record, preserving unrelated preferences. **Save** sends only what was changed on the page, with what the page showed for it, and is refused when that same choice was changed somewhere else meanwhile; **Restore defaults** takes the member’s own search choices away, which means Web, the instance language, Anytime and Moderate. Failed saves retain submitted edits. The search page reads saved defaults before searching and shows a retryable error if that read fails, rather than silently choosing different SafeSearch behaviour.

Records without search fields use Web, the instance language, Anytime and Moderate. A malformed stored SafeSearch value reads as Strict; restoring or saving a valid value repairs it. Other malformed search fields use their defaults. A syntactically valid saved option that the instance no longer supports produces a recoverable error, and explicit URL options can override it. Temporary filters never update the private record, and no search history is stored.

Images use a grid with a desktop side preview or a mobile dialog. Videos and News use text results with the supplied duration or publication date. When media is enabled, the first three Web results can show thumbnails and Videos can show thumbnails throughout the page. Browser image requests use the authenticated same-origin `/search/media` relay to SearXNG’s native signed image endpoint; original image destinations remain explicit links. Remote favicons are not loaded.

Media is on (`SEARXNG_IMAGE_PROXY=true`): pictures come through SearXNG's native image proxy, relayed on this origin. That is safe only because SearXNG's outbound traffic goes through Smokescreen, which refuses private and reserved addresses, redirect targets included ([Smokescreen](../../../../deploy/services/smokescreen/README.md)). With `SEARXNG_IMAGE_PROXY=false` the page shows an image-preview notice and keeps source and original-image links usable. The [SearXNG service guide](../../../../deploy/services/searxng/README.md) explains the native plugin, response limits and verification steps. Unsupported category URLs show an unavailable state with a Web alternative.

Right-clicking (or the Menu key, or Shift + F10) anywhere in the shell opens one site menu: on a link, **Open in new tab** and
**Copy link address**; on selected text, **Copy**; on a card's frame or words, the card's actions, with the editor's cut, copy, paste
and block types inside the words; elsewhere, **Back**, **Reload** and **Copy link to this page**. Shift + right-click always opens the
browser's own menu, and so does a right-click in a text field and a touch long-press. A page adds actions to an element with
`contextActions` in `src/lib/shell/context-menu.ts`; the shell's menu (`shell/context-menu.svelte`) collects them.

Settings live under `/settings`, which opens on its first page. A list of the settings pages sits beside the page,
or above it as a row of tabs on a phone, which scrolls sideways when it is wider than the screen. **Profile** edits the display name and description. **Privacy** chooses
who sees the profile and, below it, **Search and AI**: whether search engines may list the page and whether AI search
may show it, with an optional search title and description (both switches off until the member turns them on). The two
forms post to their own actions (`?/visibility`, `?/search`) and need no script. Search and AI is disabled, with the
stored choices kept, while the page is not shown to everyone. **Appearance** picks the device's own preference, light or dark for this browser: the `__Host-theme` cookie, which the gate
applies to every private page rendered for it. With no valid saved preference the app follows the device, and a page a
shared cache may keep follows the device without reading a cookie. **Security** lists
the member's passkeys and security keys, and adds, renames and removes them. Renaming one first asks for one of the
member's passkeys, since a name is what they pick a passkey by. Adding one needs script, and a sign-in
from within the last day; while it runs, the `__Host-passkey` cookie (Strict, five minutes) holds the registration
backend started, so the authenticator's answer goes back to the same one. **Devices** lists the browsers the member is
signed in on, named from the User-Agent each sent at sign-in, and signs another one out; this browser signs out with
the usual Sign out. It needs a sign-in from within the last day, as Better Auth's session list does. **Account** shows the handle and DID, links the sign-in server (coming soon) and signs this
browser out. It also deletes the unset.sh account, with no script: the member types their handle (or their DID when
no handle verifies), the form posts `?/delete`, and backend's `DELETE /me/account` erases what unset.sh keeps and ends
its AT Protocol grant. Deleting needs a confirmation made for it in the last five minutes (a passkey, or a code from an
authenticator app, an email or a backup code; without script the page shows the code forms), or, for a member with no
way to confirm, a sign-in from the last ten minutes. How long ago the session started does not matter. One that stopped after it began to delete records says so on every page, and the form then goes on with
the records unless the member chooses to leave the rest. On success the session cookie goes, the
browser is told to clear this origin's storage, and `/signed-out?deleted=1` says the account was deleted, or `?deleted=soon` that unset finishes it by itself. The AT
Protocol account and its records stay on the member's sign-in server.

### Chat box messages

The shell frames the chat page from unset.cc (`CHAT_ORIGIN/?dock`) and talks to it with `postMessage`, taking a message
only from that frame's window and origin. The frame sends `unset.dock.sign_in { state, stepUp? }`, `layout { menu,
window }`, `count { unread }`, `close`, `logged_out { done }`, `setup` (the box's "Continue setup", posted inside the
member's click so the popup is allowed) and `blocked` (the shell reloads its data). The shell sends `unset.dock.open
{ did }`, `menu { open }`, `shown { shown }`, `theme { theme }` and `log_out`. The sign-in ticket never passes through
the shell: on `sign_in` it only points the frame at web's `GET /chat/sign-in`.

The frame is allowed scripts and same-origin, which is safe only because unset.cc is another origin: web refuses to
start when `CHAT_ORIGIN` names its own `ORIGIN`.

## Search and sharing

The homepage's title, description, canonical URL, sharing tags and WebSite structured data are present in its
initial HTML, the same for a visitor and a member. A shared link shows the page's sentence, not the search
description; pages without a preview of their own share that sentence under the title "unset". The canonical origin
comes from `ORIGIN`, never a request header or query parameter.
`/sharing/unset.png` is the standard 1200 × 630 Unset card when there is no specialised image.

Keep `SEARCH_LISTING=off` for local development and staging. `/robots.txt` disallows crawling and `/sitemap.xml`
contains no entries, and no member's choice is read. With the setting `on`, both files are built on each request
(cached `public, max-age=300`) from the API's `GET /discoverable-profiles` (`src/lib/server/crawlers.ts`):

- robots.txt refuses the AI training crawlers everywhere (no member switch), lets every other crawler fetch every page
  so search engines can read each page's indexing instructions, and refuses the named AI search crawlers every `/@`
  path except an `Allow: /@<handle or DID>$` line for each member who turned AI search on. Those lines come last, at
  most 10,000 and within 450 KiB. The crawler tokens are listed [below](#crawler-tokens).
- the sitemap lists the homepage and each member who let search engines list their page, at most 50,000 URLs.
- only a public page whose member opted in is listed; the API decides that and verifies each handle. Web writes only
  `/@` plus DID or handle characters.
- a listing the API cannot give answers 503 (`no-store`), which RFC 9309 tells crawlers to read as "disallow
  everything", never a file that leaves the members out.

A member's page (`/@<actor>`) drops `noindex` and uses their search title and description only when the API says so
(`search` on `GET /users/:actor/profile`) and the setting is `on`. Links members typed on their page carry
`rel="nofollow ugc"`. The app shell, sign-in, account, data, health, redirects and error responses stay `noindex`
independently of this setting. Authentication still controls access to account data.

Changing the setting requires restarting the process. It does not publish new routes, approve a launch or
guarantee a search result. To inspect a configured instance, request `/`, `/robots.txt`, `/sitemap.xml` and
`/sharing/unset.png`, and compare their HTML/headers with the expected setting. From `apps/web`, `bun run check`
then `bun run test` builds the application and exercises both modes against that build. If removing previously
indexed pages, allow crawlers to read `noindex` or use the search engine's removal procedure; a crawl block alone
does not remove existing results.

See [Adding public page metadata](seo.md) for the route and content requirements.

`/health` answers 200 with only `{"status":"ok"}` while the server runs, and 503 once it is draining. SIGTERM stops
new connections, lets requests in flight finish within the grace period, and exits 0; it exits 1 when requests had to
be cut, and at once on a second signal. An unhandled rejection is logged and drains the same way, then exits 1.

### Crawler tokens

robots.txt follows RFC 9309: a crawler obeys the group naming its product token (matched case-insensitively), else
`*`; the longest matching rule wins and an equal `Allow` beats a `Disallow`; `$` ends a pattern; a crawler must read
at least 500 KiB; and a 5xx answer means "disallow everything" until the file can be read again. A line only asks, and
binds crawlers that honour robots.txt and that we name. The tokens come from ADR 0062 of the earlier repository, each
re-read on its vendor's page on 2026-12-02; a new token is a change in `crawlers.ts` with its vendor page cited in the
pull request.

- AI training, blocked on the whole site with no member switch: GPTBot, ClaudeBot, Google-Extended (a control token
  only: Google crawls with its usual agents and reads it to decide use), Applebot-Extended, meta-externalagent,
  Amazonbot, CCBot and AI2Bot (whose page does not say it reads robots.txt). Cohere and ByteDance published no page
  naming a token when ADR 0062 searched (2026-11-19), so none is guessed. OpenAI's page also names OAI-AdsBot, which
  reads only submitted ad pages and is not named.
- AI search, per member: OAI-SearchBot, PerplexityBot, Claude-SearchBot, meta-webindexer and Amzn-SearchBot. Unnamed,
  each would follow `*`'s `Allow: /`; named, each reads only the profiles whose members allowed it.
- Search engines are not named: they read each page's noindex (`seo.svelte`, the `X-Robots-Tag` header), so they must
  be let in to see it. Fetchers a person triggers (ChatGPT-User, Perplexity-User, Claude-User, meta-externalfetcher,
  Amzn-User) say robots.txt may not apply to them, so they are not named either.

## Signing in

Web holds no grant and no account data. Every cookie it sets is `__Host-`, `Secure` and `HttpOnly`
(`src/lib/server/sign-in/cookies.ts` lists them all). These three carry a sign-in:

- `__Host-sid`: the signed session token backend issued, sent to backend as a bearer header on every call for the member.
- `__Host-oauth_nonce`: for a day, the random value backend checks at the callback. The form gives it to a browser that
  has none, and no answer sets it again: one that came late could bring back a nonce that another had replaced. A
  callback another browser started, or one in a browser without this value, is refused and ends that sign-in: the
  address it came with finishes nothing anywhere. The page says so and offers the form.
- `__Host-login_target`: for two minutes, where `/login/continue` sends the browser next. It is `SameSite=Strict`,
  so only our own sign-in form leads there.

Four more help it along: `__Host-login_attempt` for the [limit on tries](#what-every-request-gets), and for ten minutes each
`__Host-login_next`, the page to come back to, `__Host-agent_request`, an agent's request, and `__Host-chat_return`, the
chat hop.

The callback clears neither the nonce nor the target. When its answer lands, the browser may hold those of a sign-in started since,
in another tab, and an old, repeated or broken callback must not cancel that one. They expire by themselves, and backend
takes each sign-in once.

Two sign-ins whose callbacks are both under way can finish in either order. Backend takes a new session only from the
browser it was made for: the first call with a session says which nonce the browser has, or `none`
(`src/lib/server/backend/session.ts` `fromBrowser`). That is the gate's question before a page, and the callback and
`/logout`, which have no gate; `src/posts.test.ts` sends a new session to every route and checks it. Where the nonce is
another by then, the page goes to `/login`, which says that the sign-in did not finish in this browser.

`/login` takes a handle and sends the browser to that account's server, which sends it back to `/auth/callback`. Its "Create an account" posts to `/login/create`, which sends the browser to the API's sign-up server (`SIGN_UP_SERVER`, prompt=create) instead, back through the same callback. Sign-up is closed unless the API has that setting: the button is still shown, and pressing it answers "Creating an account here isn't open yet."
A member whose sign-in predates a permission unset now asks for gets "Sign in again", a form posting to `/login/again`, taken only from that member's own window: it starts the authorization for the member's own DID, keeps this browser's session until the new sign-in is there, and brings them back to the page they were on (`next`).

A member's server can end unset's access while this browser stays signed in, and the API then answers `session_ended`. The page that needed it sends them to `/login/reconnect`, which says so and starts a new grant for the same account (`POST /me/reconnect`). The callback answers the session the browser already has, so its age and what the member confirmed do not change, and they are back on the page they were on. Reconnecting signs nobody out: other browsers are ended in Settings › Security, which works without the grant.

The settings pages need a session; without one they send the visitor to `/login`. `POST /logout` ends this browser's session
only, and the account's other browsers stay signed in.

The gate asks backend whose a session is, then reuses that answer for page reads by the same token for up to
`SESSION_FRESH_MS` (10 seconds), so a sign-out in another browser reaches an open tab within that time. A form post
always asks backend, and the next page read asks again, so signing out, agreeing to the terms or confirming an email
takes effect at once.

`__Host-sid` is set once, by the callback, for 400 days: the longest browsers are to keep a cookie
([draft-ietf-httpbis-rfc6265bis-20 §5.5](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis-20#section-5.5)).
Backend alone ends the session, six to seven days after its last use: a request that uses it moves the end to seven days
from then, once a day. A reconnect answers the session the browser has, so it sets no cookie either. No
page sets the cookie again: its answer could arrive after another tab has signed in, and put the earlier session over that
one's. So somebody who never stops using unset signs in anew after 400 days.

A session that is over leaves its cookie, which signs nobody in, until the next sign-in replaces it or it expires. An
answer to say so may arrive after another tab has signed in, and would remove that tab's cookie. Signing out and deleting
the account remove it, with the nonce and all that waited for a sign-in to finish (the target, the page to come back to,
an agent's request, the chat hop). So does a refusal by a call the page makes when the session ends between the gate and
that call.

One browser has one session. While it is signed in, a sign-in as another account is refused (`login.other_account`): the
member signs out first. A tab left open from before then sends its forms as whoever signed in after.
Every post therefore names the member its page was drawn for (`src/lib/shell/opened-for.ts` `asOpened`). The gate
compares the two before it counts the request, applies the setup gates or reads the body, and answers a mismatch or a
missing name with 409 `account.changed`: nothing is sent to backend, and an editor keeps its words. The few posts taken
for whoever is signed in are listed by form action, each with its reason, in their route's policy (`takesAnyMember`,
`src/lib/server/http/routes.ts`): what stays in this browser alone, signing in or out, error reports, and chat's confirm
page. `src/posts.test.ts` reads every route file and sends every other post as the wrong member, as nobody and after a
sign-out, so a new form that names no member, or a route the gate cannot check, fails there. It sends each listed post
from another member's window too, and holds what that does.

A window keeps the member it was opened for as long as its document lives (`openFor`, called by the root layout). Every
sign-in and sign-out loads a new document. Coming back to a page draws it anew for the member signed in by then, so no
posting form lets the browser put back what was typed (`autocomplete="off"`, `src/restored-words.test.ts`). Signing in
to the page's own account again lets the same window save. A form drawn for a visitor, such as a report, names nobody
and is refused once somebody signed in; one drawn for a member and sent after they signed out goes to `/login`, never on
as a visitor's. This guards against a mix-up, not an attack: backend still authorises every operation by the session.

Signing out in one tab signs out every tab of that browser; other browsers and devices stay signed in. A window shows
its member's page only while it is certain they are still signed in (`src/lib/shell/every-tab.ts`). It asks
`GET /session`: 204 while the member it was opened for is signed in, 401 for nobody, 409 for somebody else. That always
asks backend, and counts as no use of the session (`session-use: none`), so a tab left open keeps nobody signed in; it sets and removes no cookie. A
yes counts for five minutes; a window in view asks every two, and any window when it is shown again or
comes back online.

The page a sign-out or an account deletion ends on tells the other tabs over a `BroadcastChannel`, naming no account.
That is only a hint: the tab is covered (`cover.ts`) and asks. A tab the browser freezes or puts in the back/forward
cache is covered as it goes. A covered page keeps everything in it, typed words included, and comes back with the next
yes; while no answer comes it stays covered and asks again every five seconds. Only a 401 or a 409 empties it and opens
`/signed-out`, or `/` when another account is signed in. A window with no script changes only at its next request.

Beside every Sign out the page says that every tab goes and that unsaved changes in them are lost, since a tab the
browser put to sleep cannot say so itself. The others are asked first, for up to 200 ms
(`src/lib/shell/sign-out-question.svelte`). If one holds unsaved words, or the page itself does, the member is asked
before anything ends.

Opening `/notifications` marks its list seen, unless another site sent the browser there (`Sec-Fetch-Site`): that page
may never have been shown.

The same holds for what a window's scripts read. SvelteKit reads a page's data again while the page stays open, so the
root's client wraps `window.fetch` (`src/lib/shell/window-reads.svelte.ts`) and every read says whom the window was
opened for (`x-opened-for`: a DID, or `visitor`). The gate answers 409 `account.changed` when another member is signed
in, before anything of theirs is read. A refused read of the page on screen leaves its data and typed words as they are,
and a notice above the page asks for a reload; it goes once the window's own member is signed in again. A link followed
then opens a new document, which is the new member's. A window left open since before this check sends no header and is
let through.

A sign-in lands on `/setup/continue`, which shows the setup roadmap (`/setup`) while a required step is left and
goes home otherwise. Each step's state comes from what the member saved (`src/lib/setup/steps.ts`): the terms, a
display name, a passkey. Only the terms and the profile hold a member in setup: the passkey step offers **Skip for
now**, and home's card reminds them until a passkey exists. Messages is optional, links to the chat page's own setup
and follows chat's answer (`GET /me/chat/setup`).

Member pages are open only to accounts that agreed to the current terms and privacy notice, and whose email is
confirmed. Backend keeps the versions a member agreed to (`PUT /me/legal`) and passes them on with every session read
(`GET /me/session` `legal`); a route whose policy says `session: "required"` sends a member who never agreed, or agreed
to older versions than the dates at the top of `src/lib/legal/*.md`, to `/setup/terms` first. The form sends the
versions it showed; if a document changed while the page was open, nothing is recorded and the page asks again.
unset.sh never sees the email address and sends no mail: backend asks the member's sign-in server and passes on its
answer (`email`). The same routes send a member whose server says "not confirmed" to `/setup/email` (`src/lib/server/sign-in/email-gate.ts`).
That page explains that the sign-in server confirms the email, offers **Check again** (`POST /setup/email`, which asks
that server now and carries on to `/setup/continue` once it says confirmed) and **Sign out**. Both pages' policy is
`session: "onboarding"`: they need a member, and the gates do not apply to them. Pages anyone may see, sign-in,
sign-out and health are not gated. A member the server cannot judge (`unknown`: a sign-in from before unset.sh asked
to read the email, or a server that has not answered yet) is let through: the gate keeps out unconfirmed accounts,
and backend still authorises every operation.

### Chat door hop

`GET /chat/sign-in?state=<door value>[&dock][&step-up][&reset|&force-reset]` is the unset.sh half of the chat door's
sign-in. The door on unset.cc set `state` in this browser. For the signed-in member the API signs a 60-second ticket
bound to it, and the browser goes back to the door with the ticket in the fragment: `CHAT_ORIGIN/#ticket=...` for a
tab, `CHAT_ORIGIN/?dock#ticket=...` for the shell's chat box. Only this redirect's `Location` carries the ticket: no
page, script or log line holds it, and a fragment never reaches a server or a `Referer`. Every refusal goes to
`/chat/confirm`, which says what to do next and can be shown inside the box's frame.

- `step-up`: the member chose their recovery key over their chat passkey, so the API asks for the unset.sh passkey
  step-up as it does without one.
- `reset` (with `step-up`): the chat page's "Start setup again". It needs a second ticket for the same value
  (`reset=...` in the fragment beside the first) to reset the member's chat signing identity. The API signs it only
  after a confirmation made for this value on `/chat/confirm`.
- `force-reset` (with `step-up`, never with `reset`): "Lost your passkey and recovery key?". Its second ticket
  (`force-reset=...`) is the API's erase-key ticket, which gives the member a new chat key whatever vault they have;
  the old one is kept for an old recovery key. Gated the same way.

## The image

`Dockerfile` builds the image that deployment runs: `vite build` in a build stage, then a distroless Bun stage
that runs `bun server.ts` as uid 65532 with no `node_modules`, because the build bundles every dependency. The image
takes every setting above from its environment and holds no secret. It sets `LISTEN_HOST=0.0.0.0` so the private
container network can reach it; local published ports must be restricted to loopback. A host process instead defaults
to `127.0.0.1`. Its health check calls `/health` on `LISTEN_PORT`. [Run web on this machine](../../../../deploy/README.md#run-web-on-this-machine)
explains direct development access and its sign-in limitations.

Web uses this repository's own `packages/brand`, which the Dockerfile copies in, and
the image installs only web's dependencies, so it needs no package token. Build it from the repository root,
because the Dockerfile copies the workspace:

```sh
docker build -f apps/web/Dockerfile .
```
