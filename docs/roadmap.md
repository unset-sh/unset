---
title: Roadmap
description: Future plans for Unset, as direction rather than a promise.
---

This page is future plans. It is direction, not a promise. Every other page in these docs describes only what the code does today.

Unset is a privacy-first, modular and decentralised platform for your identity, your content, your conversations and your communities. Social publishing is one part of that, beside a personal space on the web, private messaging, communities, and a way to take all of it with you. The aim is a portable identity and data you control, with services you can choose, combine, host yourself or leave, and still keep your digital life. What matters is how much control you have over that life once you are here.

The products share one foundation of identity, permissions, storage and interfaces, and they do not depend on each other. You can use your Unset identity without the social features, send a message without publishing a profile, or host your own data server and still take part.

The work has an order. Trust comes first, then usefulness, then independence, then sustainability. That first layer is where the finishing and the hardening happen, and it comes before a new major feature, so the foundation can carry what makes Unset different.

## Trust

Identity, sessions, security, permissions, storage and the control you have over your own account.

### Identity

A portable [AT Protocol](https://atproto.com) identity: a DID (decentralised identifier) and a handle. Your data lives on a Personal Data Server (PDS). Unset hosts that server by default.

### Privacy and control

You decide who sees what. You can export your data and you can delete it. You can manage your sessions and your devices.

An Interest Profile shows why something was recommended. You can edit it, reset it or switch it off. Personalisation draws only on what you have allowed: public activity, and interests you picked. Private messages, private community memberships, drafts and bookmarks stay out of it.

Unset collects as little personal information as reasonably possible.

## Usefulness

Profiles, publishing, feeds, messaging and communities.

### Profiles and spaces

Your space is a personal homepage, and the profile is one part of it. A fixed identity panel sits beside a space you arrange yourself, from safe predefined blocks: text, links, galleries and posts.

What you put there is controlled Markdown and sandboxed, predefined components. Someone else's browser does not run your code, and it does not run arbitrary HTML, CSS or JavaScript.

### Social and publishing

Posts, articles and photos, and video as part of the same area. Feeds are chronological. You pick them and you subscribe to them, in place of one engagement-driven algorithm.

### Communication

Direct messages and group messages on [Matrix](https://spec.matrix.org/), shown as a native part of Unset, and end-to-end encrypted where Matrix supports it. Voice and video belong to this area as well.

### Communities

A community has its own administrators, its own moderation and its own rules. People can find it through Unset.

### Search and discovery

One search box covers Unset's own public content, through OpenSearch, and the wider web, through SearXNG. A provider interface sits in front of both, so either one can be replaced.

Private content stays out of search: out of the results, the snippets and the indexes.

## Independence

Self-hosting, federation, portable infrastructure and third-party modules.

You can move your PDS onto a server you run, for a family or on your own. A community can run on its own infrastructure and federate. Unset reuses open protocols for this, rather than inventing new ones: AT Protocol for identity and records, Matrix for messaging, and [ActivityPub](https://www.w3.org/TR/activitypub/) where interoperability calls for it.

### Modules

Optional applications, from Unset or from independent developers, plug into the interface through documented contracts, and each contract is permission-controlled. A Privacy Center, for privacy audits, is one of them.

The module system itself is part of Unset Core, so the product is useful with no optional module installed.

## Sustainability

Hosting, optional paid services and modules. Unset earns from services such as hosting, storage and optional paid features. It does not sell personal information.

## Unset Core

Unset Core is the part that has to be useful on its own, with no module installed. It covers identity and security, profiles, publishing and feeds, communities and moderation, Matrix messaging, personalisation, search, a keyboard command palette, privacy controls, and the module system itself.

## Still research

These ideas are still research:

- Dedicated, isolated environments, whose data the Unset operator cannot read.
- Small, low-cost PDS hardware for families.
- Onion-service access.
- A marketplace for modules, once the module system has proven itself.

## Next up

The pieces below are already filed. They are direction too.

- Move object storage from Garage to RustFS ([#74](https://github.com/unset-sh/unset/issues/74)) and remove Garage from this repository ([#75](https://github.com/unset-sh/unset/issues/75)).
- Update Bun ([#65](https://github.com/unset-sh/unset/issues/65)) and OpenFGA ([#67](https://github.com/unset-sh/unset/issues/67)).
- Broaden the fail-closed test coverage for OpenFGA checks ([#63](https://github.com/unset-sh/unset/issues/63)).
- Tighten API and web security defaults ([#68](https://github.com/unset-sh/unset/issues/68), [#69](https://github.com/unset-sh/unset/issues/69), [#70](https://github.com/unset-sh/unset/issues/70), [#71](https://github.com/unset-sh/unset/issues/71), [#72](https://github.com/unset-sh/unset/issues/72), [#73](https://github.com/unset-sh/unset/issues/73)).
- A reviewer that reads the code already in the repository and reports what it finds ([#66](https://github.com/unset-sh/unset/issues/66)).
- Remove configuration that no longer matches this tree ([#83](https://github.com/unset-sh/unset/issues/83), [#84](https://github.com/unset-sh/unset/issues/84)).
- A staging image pipeline, one per image ([#64](https://github.com/unset-sh/unset/issues/64)).
