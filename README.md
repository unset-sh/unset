# unset

**Your identity. Your data. Your space on the internet.**

unset is a privacy-first, modular and decentralised platform that gives people control over their online identity,
their content, their conversations and their communities. It is not meant to be another social network. Social
publishing is one part of it, next to a personal space on the web, private messaging, communities and the tools to
take all of it elsewhere.

Most people depend on a handful of companies for their social identity, photos, conversations, communities and
personal pages. Those companies own the infrastructure, set the rules and usually hold the data. unset offers a
different model: a portable identity, data the person controls, and services they can choose, combine, host
themselves or leave without losing their digital life.

> This README describes where unset is going and what exists today. Everything under
> [The vision](#the-vision) is direction, not a promise of a feature or a date. What is built is listed under
> [What exists today](#what-exists-today).

## Principles

| Principle            | What it means for unset                                                         |
| -------------------- | ------------------------------------------------------------------------------- |
| **Privacy**          | Collect as little personal information as reasonably possible.                  |
| **Ownership**        | People control their identity, their content and their data.                    |
| **Portability**      | Anyone can leave without losing their digital life.                             |
| **Decentralisation** | People can eventually host their own services and communities.                  |
| **Modularity**       | People choose the applications and features they want.                          |
| **Interoperability** | unset talks to other platforms and independent services through open protocols. |

Success is not measured by how many features unset has next to Bluesky, Discord, Reddit or Nextcloud. It is
measured by how much control a person has over their digital life after joining.

## The vision

unset is a set of connected products on one shared foundation of identity, permissions, storage and interfaces.
They share that foundation without depending on each other: someone can use their unset identity without the
social features, message without publishing a profile, or host their own data server and still take part.

| Area                      | The idea                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Identity**              | A portable AT Protocol identity (a DID and a handle) whose data lives on a Personal Data Server (PDS). Hosted by unset by default, movable to a server the person runs, for a family or on their own. |
| **Profiles and spaces**   | A personal homepage, not just a profile: a fixed identity panel next to a space people arrange themselves from safe, predefined blocks (text, links, galleries, posts).                               |
| **Social and publishing** | Posts, articles, photos and later video, with chronological feeds people pick and subscribe to rather than one engagement-driven algorithm.                                                           |
| **Communication**         | Direct and group messaging, and later voice and video, on Matrix, presented as a native part of unset and end-to-end encrypted where Matrix supports it.                                              |
| **Communities**           | Communities with their own administrators, moderation and rules, discoverable through unset and, later, able to run on their own infrastructure and federate.                                         |
| **Search and discovery**  | One search box over unset's own public content (OpenSearch) and the wider web (SearXNG), behind a provider interface so either can be replaced.                                                       |
| **Privacy and control**   | Visibility settings, data export and deletion, session and device control, and an Interest Profile that shows why something is recommended and can be edited, reset or switched off.                  |
| **Modules**               | Optional applications, from unset or independent developers, that plug into the interface through documented, permission-controlled contracts. A Privacy Center for privacy audits is one of them.    |

unset Core, the part that must be useful without any module, covers identity and security, profiles, publishing
and feeds, communities and moderation, Matrix messaging, personalisation, search, a keyboard command palette,
privacy controls, and the module system itself.

A few rules hold for all of it:

- **No user code runs in someone else's browser.** Profile content is controlled Markdown and sandboxed,
  predefined components, never arbitrary HTML, CSS or JavaScript.
- **Personalisation uses only what people allowed.** Public activity and interests they picked, never private
  messages, private community memberships, drafts or bookmarks.
- **Private content never leaks through search**, its results, snippets or indexes.
- **unset earns from services, not from data**: hosting, storage and optional paid features, never selling
  personal information.
- **Reuse open protocols** instead of inventing them: AT Protocol for identity and records, Matrix for messaging,
  ActivityPub where interoperability calls for it.

Further out, and still research: dedicated, isolated environments whose data the unset operator cannot read,
small low-cost PDS hardware for families, onion-service access, and a marketplace for modules once the module
system has proven itself.

## How it gets built

In layers, and the first layer comes first:

1. **Trust:** identity, sessions, security, permissions, storage and user control.
2. **Usefulness:** profiles, publishing, feeds, messaging and communities.
3. **Independence:** self-hosting, federation, portable infrastructure and third-party modules.
4. **Sustainability:** hosting, optional paid services and modules, without selling privacy.

Launching later on a solid foundation beats launching early on one that cannot carry the things that make unset
different. The current work is the first layer: finishing and hardening the core before new major features arrive.

## What exists today

unset is early, and the first layer is where the work is. What the code does now:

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
  reaches only what the member granted. The Hello plugin is the first one; see [docs/plugins.md](docs/plugins.md).
- **Agents:** an MCP server at `/mcp`. The member allows each agent once through OAuth; there is one read tool for
  now. See [docs/agents.md](docs/agents.md).
- **Communities** on Atmosphere Groups (`org.atgrp.*`): the API and screens for founding, joining and managing
  members are written, and the group host runs on staging. Founding a community still needs invite codes and
  `FOUNDER_ISSUERS`, which staging does not set yet, so communities are not usable.
- **Underneath:** `may()` in `packages/authz` decides what OpenFGA holds: a member's own resources, a profile's public,
  signed-in and owner-only levels, and what each plugin was granted. It refuses when OpenFGA cannot answer. Audiences
  (followers, friends, people chosen) and blocks are decided by the member's PDS spaces and the graph domain, and a
  profile read combines them with `may()`; they stay out of OpenFGA, which fills gaps only, so there is no third copy to
  keep in step. An AppView index of public records is fed by Tap; the `sh.unset.*` lexicons are not yet published.

Everything else in [The vision](#the-vision) is not built yet.

## The code

One Bun workspace: apps under `apps/`, the packages they share under `packages/`.

| Folder                                                   | What it owns                                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `apps/web`                                               | The SvelteKit application: routes, server rendering, screens, web sessions and the web image          |
| `apps/api`                                               | Product operations, the internal API (Elysia), domain rules, database migrations and the server image |
| `apps/chat`, `apps/chat-door`, `apps/chat-server-policy` | Chat page, its sign-in door on unset.cc and the Synapse policy module                                 |
| `apps/image-worker`, `apps/indexer`                      | Picture conversion, and the AppView index fed by Tap                                                  |
| `apps/plugin-runner`, `apps/plugin-hello`                | The workerd isolate runner for plugin calls, and the Hello plugin                                     |
| `packages/authz`                                         | Who may do what: the OpenFGA model and the `may()` port the apps ask                                  |
| `packages/card-grid`                                     | The card board's columns and each kind of card's size limits, which web draws and the API enforces    |
| `packages/db`                                            | The `app` schema's tables and the Drizzle helpers the apps query Postgres with                        |
| `packages/lexicons`                                      | The `sh.unset.*` schemas and the code generated from them                                             |
| `packages/plugin-contract`, `packages/plugin-sdk`        | What Core and a plugin agree on, and the kit a plugin is written with                                 |
| `packages/server-kit`, `packages/seal`                   | Config, logging and request ids every server shares; envelope encryption for stored secrets           |
| `packages/chat-envelope`                                 | The signed envelope the chat services pass each other                                                 |
| `packages/avatar`, `packages/picture-metadata`           | The generated avatar, and stripping a picture's metadata on the device                                |
| `packages/brand`, `packages/rendering`, `packages/ui`    | Visual contract and tokens (private, unpublished), preview images, and the shadcn-svelte components   |
| `deploy`                                                 | How the stack runs: one folder per service, one per environment (org-0023)                            |

`apps/web` calls `apps/api` over the internal API and never imports its database or domain code; the browser
never calls the API directly.

- [docs/README.md](docs/README.md): how the pieces connect, where files go and how a feature is wired.
- [docs/stack.md](docs/stack.md): each tool, its version and how this tree uses it.
- [docs/roadmap.md](docs/roadmap.md): where unset is going, as direction rather than a promise.
- [deploy/](deploy/README.md): how the stack runs, by service and by environment.
- [Running the web process](apps/web/docs/site/running.md) and
  [how the server's routes answer](apps/api/docs/api-conventions.md).
- [AGENTS.md](AGENTS.md): shared repository instructions and links to each folder's scoped guidance.
  Each `CLAUDE.md`, including the [root file](CLAUDE.md), imports its adjacent `AGENTS.md`.
  Workspace commands live in each `package.json`; [deploy/README.md](deploy/README.md) has deployment commands.

## Working here

Needs Bun 1.4.5 exactly (`.bun-version`; CI refuses any other), Docker Compose 2.20 or later, Python 3 (the root check
runs two Python scripts) and, for Claude Code's prompt hook, Node 22.18 or later.

```sh
bun install
docker compose up -d           # a local OpenFGA, Postgres and Valkey for the tests
bun run check
```

To run the product itself, not just its tests, follow [deploy/README.md](deploy/README.md).

`bun run check` runs formatting, ESLint, the boundary rules, the unused-code check, the dependency advisory and
release-age checks, the generated env-var tables and plugin contract checks, each workspace's own check, every test
suite through `bun run test --strict` (root `bun test`, web's Vitest suite and the service-backed tests), and the
agent-kit, agent-asset and Coolify file checks. CI runs those checks by folder. A pull request always runs the root
checks, and a workspace's own check and tests when that folder or a folder it depends on changed. A push to
`staging` or `main` runs every workspace.

Tests that need Postgres, OpenFGA or Valkey fail, rather than skip, when it is absent. From the repository root,
after `docker compose up -d`: `PGHOST=127.0.0.1`, `PGUSER=postgres`, `PGPASSWORD=local-only`,
`VALKEY_URL=redis://127.0.0.1:6379`, `VALKEY_PASSWORD=local-only-valkey-password-for-tests`. OpenFGA tests default to
`FGA_URL=http://127.0.0.1:8080` and `FGA_KEY=local-only-openfga-key`.

Tests of the chat services need `docker compose --profile chat up -d --build synapse rustfs`, with
`SYNAPSE_URL=http://127.0.0.1:8008` and `RUSTFS_URL=http://127.0.0.1:9100`; `bun test` skips them (see `bunfig.toml`).

Outside code contributions are not accepted for now. How changes land, and the house rules for comments and migrations, are in [CONTRIBUTING.md](CONTRIBUTING.md).

Licensed under the GNU Affero General Public License v3.0 only, except `packages/lexicons`, `packages/plugin-contract`
and `packages/plugin-sdk`, which are MIT so plugin authors can use them. Copyright (c) 2026 Alex (Undefined6799).
Runtime third-party notices are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
