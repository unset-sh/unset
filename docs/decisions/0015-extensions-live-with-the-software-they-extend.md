# 0015. Extensions live with the software they extend

Status: proposed. Date: 2026-12-15.

## Context

Some features need our code to run inside outside software, such as Synapse or SearXNG. That code is loaded by that
software, versioned with it and installed the way its docs say, so it belongs with it. Keeping it there puts everything
for one upgrade in one place.

## Decision

We will put each extension in an extension folder inside that software's folder under deploy/services/, next to its
compose file. We will install it the way the software documents and switch it on in that software's own config. The API
will not call extensions directly.

## Exceptions

An extension that grows to need its own tests and release cycle can become a package, with a record saying why.

## Consequences

Our code inside outside software is easy to find during that software's upgrade. It sits outside the TypeScript
workspace, so it needs its own checks.

## Alternatives considered

Extensions in packages/: rejected, they aren't shared TypeScript code and don't run in our processes.

## Sources

- Synapse, [Modules](https://element-hq.github.io/synapse/latest/modules/index.html): installed as a Python package and
  switched on in Synapse's own config.
