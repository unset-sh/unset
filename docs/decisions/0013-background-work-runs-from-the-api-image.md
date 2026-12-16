# 0013. Background work runs as processes of the API image

Status: proposed. Date: 2026-12-15.

## Context

Our server code is one TypeScript codebase on one runtime. The Twelve-Factor app describes one codebase running as
several process types. Some work must be kept apart from requests or from secrets, such as handling untrusted pictures,
and that calls for a separate process with container limits, not separate code. Fewer images means fewer builds and
deploys for a small team.

## Decision

We will build one API image and run each kind of background work as its own process type from it: the API, the indexer,
msg-devices (chat devices and passkey locks), the image worker, the graph worker, the plugin worker, the picture proxy
and the migration job. We will run the image worker in its own container with a memory limit, no secrets and no network.
We will not run a separate plugin runner for now.

## Exceptions

A process that needs a different runtime, or a much smaller attack surface than the API image allows, can get its own
image, with a record saying why.

## Consequences

One image to build and version for all our server code. A bug in shared code can reach every process at once, and
isolation depends on process and container settings being right. Each process type needs its own health checks.

## Alternatives considered

Everything inside one API process: rejected, slow jobs would block requests and the image worker would lose its
isolation. One image per service: rejected, more deploys for little gain.

## Revisit when

unset moves to Kubernetes, or one process needs to scale very differently from the API.

## Sources

- The Twelve-Factor App, [Processes](https://12factor.net/processes) and
  [Concurrency](https://12factor.net/concurrency): one codebase run as several process types.
