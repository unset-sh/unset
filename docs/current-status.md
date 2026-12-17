# What exists today

This inventory describes the source implementation, not a production availability guarantee. For the product overview, see the [README](../README.md); future work lives in the [roadmap](roadmap.md).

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
