# 0016. Outside services: one folder each, named after the software

Status: proposed. Date: 2026-12-15.

## Context

Anyone running or reviewing unset should see what software runs by listing one folder. A role name such as chat or
search hides the software and has to be translated, while the software's own name matches its docs. Outside code copied
into the repo goes stale and hides upgrades, while a pinned version changes in one line. Compose include is Docker's
documented way to split compose files.

## Decision

We will give each outside software its own folder in deploy/services/, named after the software itself, with its own
compose file, and pull those into each environment with Compose include. We will pin each outside software's version and
never copy its code into the repo. Our own code stays in apps/ and packages/. deploy/README.md will say why each service
is there and how it talks to the app.

## Exceptions

A service used in only one environment lives in that environment's folder.

## Consequences

What runs is visible at a glance, and upgrades are one-line changes. Splitting compose files means checking that
services still share the right networks.

## Alternatives considered

One long compose file: rejected, too hard to review. Role names: rejected as an abstraction that hides the software.

## Still open

Whether Coolify reads Compose include. Docker's docs say services from included files share the default network, so
networking isn't open.

## Sources

- Docker, [Compose include](https://docs.docker.com/compose/how-tos/multiple-compose-files/include/) and the [include
  reference](https://docs.docker.com/reference/compose-file/include/).
