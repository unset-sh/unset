# What exists today

This inventory describes the source implementation, not a production availability guarantee. For the product overview, see the [README](../README.md); future work lives in the [roadmap](roadmap.md).

unset is early, and the first layer is where the work is. What the code does now:

- **A public homepage** for signed-out visitors: what unset is, with placeholder wording, and a link to sign in. It
  has no form. Creating a new account works only where the API has a sign-up server (`SIGN_UP_SERVER`); without one,
  sign-up is closed and people sign in with an account they already have.
- **Sign-in with any AT Protocol account.** The member's own server asks for their password; unset never sees it.
  The server holds the OAuth grant and a Better Auth session. A first sign-in walks through setup: terms, profile,
  privacy, a way to confirm the account (a passkey, an authenticator app or a security email) and chat.
- **A page** the member arranges as a board of cards: text, pictures, links, contact, code, projects, skills,
  article and embed. Cards are `sh.unset.*` records on the member's own PDS. The profile (name, avatar,
  description) is public; private parts live in AT Protocol spaces with an audience: followers, friends, people the
  member chooses, or only them. Explore lists members' public pages, and signed-out visitors can browse it.
- **Pictures:** a private gallery at `/me/pictures`. Metadata is stripped on the device before upload, an isolated
  worker re-encodes each picture to WebP, and a PDQ hash check against a known-abuse list runs before it is kept. A
  picture takes the audience of whatever embeds it.
- **People:** follow anyone, friend requests the other person accepts, block, mute, a message-request inbox and a
  badge for official accounts.
- **Chat:** end-to-end encrypted one-to-one messages on Matrix (Synapse), served on unset.cc through its own sign-in
  door. The chat key is unlocked with a passkey and has a recovery key; partners are told when someone resets it.
- **Bookmarks, notifications** with per-kind settings, and **link previews**.
- **Search** over members and over the web through SearXNG, with search settings. Outside content, such as embeds,
  loads only when the member chooses.
- **Safety:** reporting an account or a record to unset's moderators (Ozone), checks of text against known-abuse
  lists, and limits for new accounts.
- **Settings** for profile, privacy, appearance, accessibility, notifications, search, blocked accounts, security
  (passkeys, authenticator, signed-in browsers, message history) and the account, including export and deletion.
- **Plugins:** Core runs a plugin's backend in its own workerd isolate (`apps/plugin-runner`), and the plugin
  reaches only what the member granted. The Hello plugin is the first one; see [plugin guide](plugins.md).
- **Agents:** an MCP server at `/mcp`. The member allows each agent once through OAuth; there is one read tool for
  now. See [agent guide](agents.md).
- **Communities** on Atmosphere Groups (`org.atgrp.*`): the API and screens for founding, joining and managing
  members are written, and the group host runs on staging. Founding a community still needs invite codes and
  `FOUNDER_ISSUERS`, which staging does not set yet, so communities are not usable.
- **Underneath:** `may()` in `packages/authz` decides what OpenFGA holds: a member's own resources, a profile's public,
  signed-in and owner-only levels, and what each plugin was granted. It refuses when OpenFGA cannot answer. Audiences
  (followers, friends, people chosen) and blocks are decided by the member's PDS spaces and the graph domain, and a
  profile read combines them with `may()`; they stay out of OpenFGA, which fills gaps only, so there is no third copy to
  keep in step. An AppView index of public records is fed by Tap; the `sh.unset.*` lexicons are not yet published.

Everything else in [the roadmap](roadmap.md) is not built yet.

## Rules that are changing

An approved refactor replaces some of the rules this repository works by. **What binds today is the "Today" column.**
It stays the rule, with its tests, until the row in the last column has landed and passed its checks. A rule marked
"until N13" anywhere in this repository means this table. "After" is the direction, not permission to build it: start a
row only when Alex has authorized it. A proposed decision record describes "After"; it doesn't change what binds today.

The pull request that completes a row removes its line here and its markers (`git grep -n "until N13"`). Chat, MAS and
chat keys are not part of the refactor.

| Subject                  | Today                                                                                                           | After                                                                                                                                                                   | Ends with                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Authorization            | OpenFGA authorizes through `may()`; model and tuples in `packages/authz`                                        | Typed `may()` and each route's declared policy, without OpenFGA ([0012](decisions/0012-api-code-follows-elysia-feature-folders.md))                                     | N13, once the same permission cases pass on both. The old database goes after N14 |
| API layout               | `modules`, `domains`, `libs`, `server` and `wiring`; `main.ts` and `wiring/` compose                            | 16 modules as Elysia plugins, `app.ts` composes ([0012](decisions/0012-api-code-follows-elysia-feature-folders.md))                                                     | N17                                                                               |
| API types for web        | `bun run app-types` generates `internal/app.d.ts`                                                               | `tsc` emits the declarations                                                                                                                                            | N12                                                                               |
| Elysia                   | `2.0.0-rc.6`                                                                                                    | The newest compatible Elysia 2 release candidate ([stack](stack.md))                                                                                                    | N08                                                                               |
| Page and graph work      | The graph worker process claims `appview.page_change` and `app.graph_due` rows                                  | BullMQ jobs in the API; `page_change` stays as the durable marker ([0013](decisions/0013-background-work-runs-inside-the-api.md))                                       | N14 (C1 adds BullMQ and its queue Valkey)                                         |
| Plugin events            | The plugin worker process reads the `plugin-events` Valkey stream; events are hourly, daily and profile changes | BullMQ jobs in the API; member events only, no hourly or daily ones ([0014](decisions/0014-plugins-are-approved-packages-run-in-isolation.md))                          | N15                                                                               |
| Cleanup                  | Housekeeping at API startup and hourly                                                                          | BullMQ schedulers, with recovery at startup                                                                                                                             | N29                                                                               |
| Public records           | The indexer process and `libs/tap` read Tap                                                                     | One `TapChannel` consumer in the API, with takeover ([0013](decisions/0013-background-work-runs-inside-the-api.md))                                                     | N34                                                                               |
| Image conversion         | `apps/image-worker`, its own app and image                                                                      | Still an isolated process, without secrets or network ([0013](decisions/0013-background-work-runs-inside-the-api.md))                                                   | N42                                                                               |
| Plugin runs              | One workerd process per plugin; callbacks over HTTPS to the API's plugin-call listener                          | One process per run, four at once at first; callbacks on the run's own WebSocket ([0014](decisions/0014-plugins-are-approved-packages-run-in-isolation.md))             | N06                                                                               |
| Plugin packages and data | Package store with the `PLUGIN_PACKAGES` list, Core 2, values in the `plugin-data` bucket                       | Approved packages bundled by hash, Core 3, values in the member's Space, consent in Postgres ([0014](decisions/0014-plugins-are-approved-packages-run-in-isolation.md)) | N47, which activates N44, N45 and N46 together                                    |
| Database                 | `packages/db` owns migrations; pools per use                                                                    | `packages/db` owns migrations; two application logins, four pools at first ([0017](decisions/0017-packages-db-is-the-database-home.md))                                 | N23 for migrations, N24 for access and pools                                      |
| Outbound HTTP and Valkey | Several guarded transports in `libs/egress`; Lua scripts and fallback counters                                  | One guarded fetch; Bun's Redis client with native counters ([0022](decisions/0022-built-ins-and-proven-packages-first.md))                                              | N19 for fetch, N25 for Valkey                                                     |
| Browser sessions         | A session ends with its AT Protocol grant                                                                       | Session and PDS credentials are separate ([trust boundaries](trust-boundaries.md))                                                                                      | N31                                                                               |
| Membership               | A member whose PDS has no Spaces keeps a public page                                                            | Membership needs a PDS with Spaces ([Spaces](protocol/spaces.md))                                                                                                       | N33                                                                               |
| Health checks            | One `GET /health` readiness probe per process                                                                   | Readiness and liveness apart                                                                                                                                            | C6                                                                                |
| Traces                   | None are exported; Traefik makes a request ID                                                                   | SvelteKit starts trusted traces; the request ID stays ([0019](decisions/0019-sveltekit-starts-trusted-traces.md))                                                       | L3, a launch gate outside the refactor                                            |
| Hosting                  | Docker Compose, deployed by Coolify; a K3s staging for the refactor is being built beside it                    | K3s, Longhorn and CloudNativePG ([0016](decisions/0016-outside-services-one-folder-each.md))                                                                            | L3 for production, a launch gate outside the refactor                             |
