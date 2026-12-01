---
title: "Web"
description: "The unset.sh web application: routes, server rendering, screens and web-specific integrations."
type: docs
cascade:
  type: docs
menus:
  main:
    weight: 100
params:
  doc_kind: overview
---

`apps/web` in [unset-sh/unset](https://github.com/unset-sh/unset) is Unset's SvelteKit application: routes, server
rendering, layouts, screens, web sessions and the web image build.

The running app serves sign-in, the app shell, settings, logout and health. The browser talks only to this process.
This process calls the server's internal API and holds no account record of its own. How the process starts, which
settings it reads, and what it does with a request is in [Running the web server](running.md). How the owner edits
their profile card board is in [Editing your profile page](profile-editor.md).

Further screens still move across from [Undefined6799/unset](https://github.com/Undefined6799/unset), which stays
read-only.

## What belongs here

- SvelteKit routes, server rendering and request and response presentation.
- Feature screens, interactions and client state, organised around what a person does.
- Web sessions, form decoding and web-specific edge adapters.
- Client capability interfaces and their server and device adapters, including messaging screens and the
  device-side protocol and encryption integration. Device keys stay on the device.
- Web tests and the web image build.

Authorisation, product operations and private data access belong in `apps/api` in the same workspace. Neither
browser code nor server rendering imports that server's database drivers or domain modules. Server rendering calls
the internal API through Eden Treaty, against the type the server generates.

## What it uses

SvelteKit 3 on Svelte 5, Vite 8 and Tailwind 4. Configuration is the `sveltekit()` plugin in `vite.config.ts`.
The production process is adapter-node's handler, started by `server.ts` on Bun 1.4.5.

- `@unset-sh/brand` tokens, fonts and assets, from the workspace package.
- `apps/api`'s internal API. Protocol records reach web through it; web does not import `@unset-sh/lexicons`.
- How the stack runs is in this repository's [deploy/](https://github.com/unset-sh/unset/blob/staging/deploy/README.md). Each environment is a folder under `deploy/environments/<env>/`. The one in the tree is `local`.

The [folder README](https://github.com/unset-sh/unset/blob/staging/apps/web/README.md) has the commands. This section
is `apps/web/docs/site/` in unset-sh/unset; edit it there.
