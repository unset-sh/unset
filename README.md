<h1 align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/readme/unset-mobile-dark.png">
    <source media="(max-width: 600px)" srcset="docs/readme/unset-mobile-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/unset-dark.png">
    <img src="docs/readme/unset-light.png" width="100%" alt="unset.sh">
  </picture>
</h1>

<p align="center"><strong>Privacy and ownership, made easy.</strong></p>
<p align="center">
  <a href="docs/current-status.md">What works today</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/roadmap.md">Roadmap</a> ·
  <a href="CONTRIBUTING.md">Development</a> ·
  <a href="SECURITY.md">Security</a>
</p>

Build a personal page, share posts and send encrypted messages. Sign in with an AT Protocol account and
keep your profile records on your own Personal Data Server.

> **In active development.** We’re testing the core features on staging. A public release and the mini-app hub
> are still ahead.

## What exists today

- **Build your page.** Arrange text, pictures, links and projects as cards.
- **Choose your audience.** Share content with followers, friends or people you select.
- **Stay in touch.** Follow people, manage notifications and send end-to-end encrypted one-to-one messages.
- **Manage your account.** Review signed-in browsers, export your data or delete your account.

The [implementation inventory](docs/current-status.md) covers the details and limitations. Communities are not
usable yet. A plugin foundation exists, but a hub of mini apps is still part of the vision.

## An experience you can make your own

The vision includes a **mini-app hub**: choose the tools you need and tailor your experience around them.
Optional apps would share unset's foundation while giving you clear control over what each can access.
The core should remain useful on its own.

Personal pages, publishing, conversations and communities belong to that same vision. Open protocols and
portable data should let you change services without leaving your digital life behind. See the
[roadmap](docs/roadmap.md) for planned work and the [plugin guide](docs/plugins.md) for the foundation built today.

## What guides the project

- **Privacy people can use.** Clear choices and as little personal information collected as reasonably possible.
- **Ownership that travels.** Control over your identity and content, with ways to take them elsewhere.
- **Choice by design.** Use the features you need, with explicit permissions for optional apps.
- **Open foundations.** AT Protocol handles identity and records. Chat currently uses Matrix. We plan to move to mimid.

## Explore the project

For development, start with the [contribution guide](CONTRIBUTING.md), then the
[architecture overview](docs/README.md), [deployment guide](deploy/README.md) and [test guide](docs/testing.md).
The code is a Bun workspace: applications live in `apps/`, shared packages in `packages/`.

Bug reports are welcome through [GitHub Issues](https://github.com/unset-sh/unset/issues).
Outside code contributions are not accepted for now. Report vulnerabilities using the
[security policy](SECURITY.md).

## Licence

unset is licensed under [AGPL-3.0-only](LICENSE). The lexicons, plugin contract and plugin SDK packages use MIT
so other developers can build on those interfaces. See each package's licence and the
[third-party notices](THIRD-PARTY-NOTICES.md).
