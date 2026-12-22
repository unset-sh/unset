# 0016. Outside services: one folder each, named after the software

Status: proposed. Date: 2026-12-15, corrected 2026-12-22.

## Context

Anyone running or reviewing unset should see what software runs by listing one folder. A role name such as chat or
search hides the software and has to be translated, while the software's own name matches its docs. Outside code copied
into the repo goes stale and hides upgrades, while a pinned version changes in one line. Compose include is Docker's
documented way to split compose files. Compose on one host is enough for staging. Production needs more: surviving the
loss of a machine, and restores that have been rehearsed.

## Decision

We will give each outside software its own folder in deploy/services/, named after the software itself, with its own
compose file, and pull those into each environment with Compose include. We will pin each outside software's version and
never copy its code into the repo. Our own code stays in apps/ and packages/. deploy/README.md will say why each service
is there and how it talks to the app.

We will keep deploying with Compose, which today's staging uses. A separate K3s staging for the refactor is being built
beside it, ahead of the production work. Production moves later to K3s, with Longhorn for storage and CloudNativePG for
Postgres. That is a programme of its own, apart from the refactor, and starts with its own hosting decision. We will
keep every Compose definition until its replacement has passed isolated restores, off-site backups, a rollback and a
named operations owner. Self-hosted storage keeps three Longhorn replicas on independent nodes. Kubernetes files go in
the same service folder, beside the compose file.

## Exceptions

A service used in only one environment lives in that environment's folder.

## Consequences

What runs is visible at a glance, and upgrades are one-line changes. Splitting compose files means checking that
services still share the right networks. Until the move, one host failing takes its environment down.

## Alternatives considered

One long compose file: rejected, too hard to review. Role names: rejected as an abstraction that hides the software.
Replacing Compose during the refactor: rejected, it would leave no known-good platform to compare or go back to.

## Still open

Whether Coolify reads Compose include. Docker's docs say services from included files share the default network, so
networking isn't open.

## Sources

- Docker, [Compose include](https://docs.docker.com/compose/how-tos/multiple-compose-files/include/) and the [include
  reference](https://docs.docker.com/reference/compose-file/include/).
- [K3s](https://docs.k3s.io/), [Longhorn](https://longhorn.io/docs/) and
  [CloudNativePG](https://cloudnative-pg.io/documentation/current/).
