# 0014. Plugins are approved packages, bundled with unset and run in isolation

Status: proposed. Date: 2026-12-15, corrected 2026-12-22.

## Context

Plugins let unset grow without core changes. One shape makes them easy to write, review and document, and a manifest
shows reviewers and members what a plugin needs. This record first said that reviewed plugins could run inside the API
and call outside sites through Core's fetch gate. That was wrong: review misses things, a faulty plugin would run
beside the API's keys and database, and adding isolation after plugins rely on being trusted is the expensive order.
The isolated runner already exists. What we don't have is an outside author, so a way to distribute other people's
plugins would be built for nobody.

## Decision

**Package.** Each plugin is one package in packages/plugins/, with a manifest checked against a schema that names the
operations, settings and page it needs. unset bundles the plugins it has approved and identifies each by the hash of
its content, which never changes for a version. A plugin is known everywhere by its author's DID and its name. The hash
is checked on installations and on jobs.

**Isolation.** Every run gets its own workerd process, outside the API, with no network and no secret. At first at most
four runs execute at once across unset. A plugin reaches Core only through callbacks on the one authenticated WebSocket
of its run, and Core checks each callback again.

**Consent and data.** Members approve the operations at install. Consent is kept in Postgres and nowhere else; a plugin
that asks for more needs new consent, and lost consent means asking again. A plugin's values live in the member's own
Space on their PDS.

**Control.** An audited switch disables a plugin everywhere at once: every replica refuses new runs, callbacks and
results. Members can find, export and delete what a plugin stored after it is disabled or uninstalled.

When a plugin needs a capability the core doesn't offer, we will add it to the core as a module and offer it to plugins
as a new SDK operation. Plugins will not ship extensions.

**Deferred.** Distribution through Tangled or any other independent channel, approval records, community plugins, and
hourly or daily events. Outside sites stay closed to plugins.

## Exceptions

None.

## Consequences

Plugin authors get one template, and members see what a plugin may do before they install it. A plugin fix needs an
unset release. A process per run costs memory and start-up time. Until the replacements land, today's runner, package
store and events stay in force ([what changes, and when](../current-status.md#rules-that-are-changing)).

## Alternatives considered

Trusted plugins inside the API (this record's first version): rejected, for the reasons above. One long-lived process
per plugin: rejected, one member's run could affect another's. Tangled distribution now: deferred, no author needs it.

## Revisit when

An outside author wants to publish a plugin, or a real use needs a schedule or an outside site. Isolation and
revocation are tested again first.

## Sources

- Cloudflare, [Egress control](https://developers.cloudflare.com/dynamic-workers/usage/egress-control/): running a
  dynamically loaded worker with no outbound network.
- Chrome, [Declare permissions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions): host
  permissions approved on install.
- Figma, [Plugin manifest](https://www.figma.com/plugin-docs/manifest/): a manifest that declares what a plugin needs.
