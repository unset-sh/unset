# 0014. Plugins are trusted packages with a manifest

Status: proposed. Date: 2026-12-15.

## Context

Plugins let unset grow without core changes, and many will come from outside contributors. One shape makes them easy to
write, review and document. A manifest makes what a plugin needs visible to reviewers and to members, the way browser
extensions declare host permissions and Figma plugins declare allowed domains. While only code that unset has reviewed
can be a plugin, review protects members, and a sandbox would add complexity before it protects anything.

## Decision

We will build each plugin as one package in packages/plugins/, with a manifest checked against a schema that names the
core operations, outside sites, secrets, settings and page slots it needs. Members approve the operations and sites when
they install it. Calls to outside sites go through Core's fetch gate and nowhere else. We will create new plugins from
the generator.

We will keep one central list of plugins that unset has approved. We will run plugins inside the API and accept only
trusted code that is on that list.

When a plugin needs a capability the core doesn't offer, we will add it to the core as a module and offer it to plugins
as a new SDK operation. Plugins will not ship extensions.

## Exceptions

None while plugins are trusted.

## Consequences

Plugin authors get one template and one set of docs, and members see what each plugin reaches before they install it. A
faulty plugin can harm the API, so review is the protection for now.

## Alternatives considered

A sandboxed runner now: moved to the review-later list.

## Revisit when

Before any community plugin that unset hasn't reviewed is accepted: the sandbox comes first.

## Still open

Where plugin data lives.

## Sources

- Chrome, [Declare permissions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions): host
  permissions approved on install.
- Figma, [Plugin manifest](https://www.figma.com/plugin-docs/manifest/): networkAccess and allowed domains.
