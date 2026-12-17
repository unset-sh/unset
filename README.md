# unset

**Privacy and ownership, made easy.**

unset is a personal space for your profile, content and conversations, built around an identity you can take
with you and data you control. The goal is to make that control useful in everyday life, without requiring
technical expertise.

[Current status](docs/current-status.md) · [Documentation](docs/README.md) · [Roadmap](docs/roadmap.md) · [Development](CONTRIBUTING.md) · [Security](SECURITY.md)

> **In active development.** Core features are being built and tested on staging. A public release and the
> mini-app hub are still ahead.

## What exists today

- **Your page:** arrange text, pictures, links and projects in a space of your own.
- **Your identity:** sign in with an AT Protocol account, with profile records stored on your Personal Data Server.
- **Your conversations:** one-to-one, end-to-end encrypted messaging through Matrix.
- **Your controls:** choose audiences for content, manage account security, and export or delete your account data.
- **Everyday tools:** follow people, manage bookmarks and notifications, and search members and the web.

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
- **Open foundations.** AT Protocol for identity and records; Matrix for messaging.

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
