# Unset

**Your identity. Your data. Your space on the internet.**

Unset is a privacy-first, modular and decentralised platform that gives people control over their online identity,
their content, their conversations and their communities. It is not meant to be another social network. Social
publishing is one part of it, next to a personal space on the web, private messaging, communities and the tools to
take all of it elsewhere.

Most people depend on a handful of companies for their social identity, photos, conversations, communities and
personal pages. Those companies own the infrastructure, set the rules and usually hold the data. Unset offers a
different model: a portable identity, data the person controls, and services they can choose, combine, host
themselves or leave without losing their digital life.

> This README describes where Unset is going and what exists today. Everything under
> [The vision](#the-vision) is direction, not a promise of a feature or a date. What is built is listed under
> [What exists today](#what-exists-today).

## Principles

| Principle            | What it means for Unset                                                         |
| -------------------- | ------------------------------------------------------------------------------- |
| **Privacy**          | Collect as little personal information as reasonably possible.                  |
| **Ownership**        | People control their identity, their content and their data.                    |
| **Portability**      | Anyone can leave without losing their digital life.                             |
| **Decentralisation** | People can eventually host their own services and communities.                  |
| **Modularity**       | People choose the applications and features they want.                          |
| **Interoperability** | Unset talks to other platforms and independent services through open protocols. |

Success is not measured by how many features Unset has next to Bluesky, Discord, Reddit or Nextcloud. It is
measured by how much control a person has over their digital life after joining.

## The vision

Unset is a set of connected products on one shared foundation of identity, permissions, storage and interfaces.
They share that foundation without depending on each other: someone can use their Unset identity without the
social features, message without publishing a profile, or host their own data server and still take part.

| Area                      | The idea                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Identity**              | A portable AT Protocol identity (a DID and a handle) whose data lives on a Personal Data Server (PDS). Hosted by Unset by default, movable to a server the person runs, for a family or on their own. |
| **Profiles and spaces**   | A personal homepage, not just a profile: a fixed identity panel next to a space people arrange themselves from safe, predefined blocks (text, links, galleries, posts).                               |
| **Social and publishing** | Posts, articles, photos and later video, with chronological feeds people pick and subscribe to rather than one engagement-driven algorithm.                                                           |
| **Communication**         | Direct and group messaging, and later voice and video, on Matrix, presented as a native part of Unset and end-to-end encrypted where Matrix supports it.                                              |
| **Communities**           | Communities with their own administrators, moderation and rules, discoverable through Unset and, later, able to run on their own infrastructure and federate.                                         |
| **Search and discovery**  | One search box over Unset's own public content (OpenSearch) and the wider web (SearXNG), behind a provider interface so either can be replaced.                                                       |
| **Privacy and control**   | Visibility settings, data export and deletion, session and device control, and an Interest Profile that shows why something is recommended and can be edited, reset or switched off.                  |
| **Modules**               | Optional applications, from Unset or independent developers, that plug into the interface through documented, permission-controlled contracts. A Privacy Center for privacy audits is one of them.    |

Unset Core, the part that must be useful without any module, covers identity and security, profiles, publishing
and feeds, communities and moderation, Matrix messaging, personalisation, search, a keyboard command palette,
privacy controls, and the module system itself.

A few rules hold for all of it:

- **No user code runs in someone else's browser.** Profile content is controlled Markdown and sandboxed,
  predefined components, never arbitrary HTML, CSS or JavaScript.
- **Personalisation uses only what people allowed.** Public activity and interests they picked, never private
  messages, private community memberships, drafts or bookmarks.
- **Private content never leaks through search**, its results, snippets or indexes.
- **Unset earns from services, not from data**: hosting, storage and optional paid features, never selling
  personal information.
- **Reuse open protocols** instead of inventing them: AT Protocol for identity and records, Matrix for messaging,
  ActivityPub where interoperability calls for it.

Further out, and still research: dedicated, isolated environments whose data the Unset operator cannot read,
small low-cost PDS hardware for families, onion-service access, and a marketplace for modules once the module
system has proven itself.

## How it gets built

In layers, and the first layer comes first:

1. **Trust:** identity, sessions, security, permissions, storage and user control.
2. **Usefulness:** profiles, publishing, feeds, messaging and communities.
3. **Independence:** self-hosting, federation, portable infrastructure and third-party modules.
4. **Sustainability:** hosting, optional paid services and modules, without selling privacy.

Launching later on a solid foundation beats launching early on one that cannot carry the things that make Unset
different. The current work is the first layer: finishing and hardening the core before new major features arrive.

## What exists today

Unset is early. The repository holds a working first slice:

- **Sign-in with any AT Protocol account.** The web app starts the OAuth flow, the server holds the grant and a
  Better Auth session, and sign-out ends that browser's session.
- **A profile** the member edits, written as an `sh.unset.actor.profile` record to their own PDS.
- **Privacy settings** and a health endpoint for each process.
- **Account security:** register, list, rename and remove passkeys; list signed-in browser sessions and revoke
  another session. Passkeys do not yet replace AT Protocol sign-in.
- **The app shell**, appearance settings and a keyboard command palette for navigation, theme changes and sign-out.
  Search over members (Explore) and the web (SearXNG) is built; post search is not.
- **Authorisation** through OpenFGA: every check goes through `may()` in `packages/authz`, which refuses when
  OpenFGA cannot answer.
- **The `sh.unset.*` lexicons** for profiles, pages, cards and profile blocks, not yet published to the network.
- **The visual contract** (`packages/brand`) and **preview images** (`packages/rendering`).

Everything else in [The vision](#the-vision) is not built yet.

## The code

One Bun workspace: apps under `apps/`, the packages they share under `packages/`.

| Folder                                                    | What it owns                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `apps/web`                                                | The SvelteKit application: routes, server rendering, screens, web sessions and the web image           |
| `apps/api`                                                | Product operations, the internal API (Elysia), domain rules, database migrations and the server image  |
| `apps/chat`, `apps/chat-door`, `apps/chat-server-policy`  | Chat page, its sign-in door on unset.cc and the Synapse policy module                                  |
| `apps/image-worker`, `apps/indexer`, `apps/plugin-runner` | Picture conversion, the AppView index fed by Tap and the plugin isolate runner                         |
| `packages/authz`                                          | Who may do what: the OpenFGA model and the `may()` port the apps ask                                   |
| `packages/card-grid`                                      | The card board's columns and each kind of card's size limits, which web draws and the API enforces     |
| `packages/db`                                             | The `app` schema's tables and the Drizzle helpers the apps query Postgres with                         |
| `packages/lex`                                            | The `sh.unset.*` schemas and the code generated from them                                              |
| `packages/brand`                                          | The visual contract, CSS tokens, fonts, mark and icons. The old repository still publishes the package |
| `packages/rendering`                                      | Preview images drawn from supplied data. The old repository still publishes the package                |
| `packages/ui`                                             | The shadcn-svelte components web and chat import, copied from brand's gallery and pinned by hash       |
| `deploy`                                                  | How the stack runs: one folder per service, one per environment (org-0023)                             |

`apps/web` calls `apps/api` over the internal API and never imports its database or domain code; the browser
never calls the API directly.

The apps, brand and rendering came in with their history from their old repositories, which stay as they are
until Alex archives them.

- [docs/README.md](docs/README.md): how the pieces connect, where files go and how a feature is wired.
- [docs/stack.md](docs/stack.md): each tool, its version and how this tree uses it.
- [deploy/](deploy/README.md): how the stack runs, by service and by environment.
- [Running the web process](apps/web/docs/site/running.md) and
  [how the server's routes answer](apps/api/docs/api-conventions.md).
- [AGENTS.md](AGENTS.md): shared repository instructions and links to each folder's scoped guidance.
  Each `CLAUDE.md`, including the [root file](CLAUDE.md), imports its adjacent `AGENTS.md`.
  Workspace commands live in each `package.json`; [deploy/README.md](deploy/README.md) has deployment commands.
- The [map of every unset.sh repository](https://github.com/unset-sh/.github/blob/main/MAP.md).

## Working here

Needs Bun 1.4.5 exactly (`.bun-version`; CI refuses any other), Docker Compose 2.20 or later, Python 3 (the root check
runs two Python scripts) and, for Claude Code's prompt hook, Node 22.18 or later.

```sh
bun install
docker compose up -d           # a local OpenFGA, Postgres and Valkey for the tests
bun run check
```

To run the product itself, not just its tests, follow [deploy/README.md](deploy/README.md).

`bun run check` runs `bun fmt --check`, ESLint, the boundary rules, the dependency advisory check, each
workspace's type check, `bun test` from the root (it skips `apps/web`, which has its own Vitest suite, and the chat
tests below), the agent-kit copy check, `bun scripts/verify-agent-assets.ts`, `python3 .agents/tools/export-clients.py --check`
and `python3 deploy/environments/staging/generate-coolify.py --check`. CI runs those checks by folder. A pull request always runs the root
checks, and a workspace's own check and tests when that folder or a folder it depends on changed. A push to
`staging` or `main` runs every workspace.

Tests that need Postgres, OpenFGA or Valkey fail, rather than skip, when it is absent. From the repository root,
after `docker compose up -d`: `PGHOST=127.0.0.1`, `PGUSER=postgres`, `PGPASSWORD=local-only`,
`VALKEY_URL=redis://127.0.0.1:6379`, `VALKEY_PASSWORD=local-only-valkey-password-for-tests`. OpenFGA tests default to
`FGA_URL=http://127.0.0.1:8080` and `FGA_KEY=local-only-key`.

Tests of the chat services need `docker compose --profile chat up -d --build synapse rustfs`, with
`SYNAPSE_URL=http://127.0.0.1:8008` and `RUSTFS_URL=http://127.0.0.1:9100`; `bun test` skips them (see `bunfig.toml`).

Outside code contributions are not accepted for now. How changes land, and the house rules for comments and migrations, are in [CONTRIBUTING.md](CONTRIBUTING.md).

Licensed under the GNU Affero General Public License v3.0 only. Copyright (c) 2026 Alex (Undefined6799).
Runtime third-party notices are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
