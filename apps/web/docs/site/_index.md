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

The web app holds the complete unset.sh SvelteKit application: routes, server rendering, layouts, feature screens,
navigation, client state, web sessions and the web image build. It lives in `apps/web` of the
[unset monorepo](https://github.com/unset-sh/unset).

**Status: first slice.** Sign-in with an AT Protocol account, the member's own profile page, sign-out and a health
route, on SvelteKit 3 and Bun. More of [Undefined6799/unset](https://github.com/Undefined6799/unset), which stays
read-only, moves in step by step.

## What belongs here

- SvelteKit routes, server rendering and request and response presentation.
- Feature screens, interactions and client state, organised around what a person does.
- Web sessions, form decoding and web-specific edge adapters.
- Client capability interfaces and their server and device adapters, including messaging screens and the
  device-side protocol and encryption integration. Device keys stay on the device.
- Web tests and the web image build.

Authorisation, product operations and private data access belong to the [server](https://github.com/unset-sh/unset/tree/staging/apps/server). The browser never
calls the server: web's server code does, over a private network with mutual TLS, forwarding the member's session.
Neither browser code nor server rendering imports the server's code; web reads only its generated API type.

## What it uses

- `packages/brand` for tokens, fonts and assets, and shadcn-svelte components styled by them.
- The [server](https://github.com/unset-sh/unset/tree/staging/apps/server)'s internal API, and the `sh.unset.*` lexicons from
  [unset-sh/lexicons](https://github.com/unset-sh/lexicons).
- [Deployment](https://github.com/unset-sh/deployment) selects and runs the released web image.

[Running web](running/) has its settings and the image. The source is `apps/web/docs/site/` in
[unset-sh/unset](https://github.com/unset-sh/unset); edit it there.
