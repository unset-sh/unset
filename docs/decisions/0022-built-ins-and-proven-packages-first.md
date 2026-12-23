# 0022. Built-ins and proven packages come before our own code

Status: proposed. Date: 2026-12-15, corrected 2026-12-23.

## Context

Every line we write ourselves is a line we must test, secure and keep current. A package that many projects use has
already had its bugs found, its edge cases handled and its security fixes shipped by people who work on that one
problem. unset's core must stay simple, and each tool should be used the way its official docs show.

A review on 2026-12-15 found hand-built versions of solved problems: loggers, a job queue on Valkey streams, a rate
limiter, security headers and many small helpers. Building and keeping them took time that belonged to unset's own
features. Searching first has to be the normal first step, not something one remembers to do.

## Decision

We will look for an existing solution before we write code for any general problem, in this order:

1. **Built-ins:** before writing any helper, we will check the Bun docs, then the docs of the framework in use
   (Elysia, SvelteKit, Drizzle) and the web platform, and use what they already provide, as their docs show.
   Examples: Bun's fetch, password hashing and test runner, Elysia's official plugins, SvelteKit's `csp` setting.
2. **A proven package:** one that passes every check below, used through its documented API.
3. **Our own code:** only when neither fits, recorded as an exception.

We will count a package as proven when it passes all of these checks:

| Check              | What we look at                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Maintained         | A release or commit in the last 12 months, and issues that get answers                                                            |
| Widely used        | Many dependents and weekly downloads on npm, or published by the project it serves (for atproto, the atproto team's own packages) |
| Fast and well made | Built with speed in mind (its docs or benchmarks show it), small, typed and tested                                                |
| License            | Compatible with AGPL-3.0-only, unset's license                                                                                    |
| Runs on Bun        | Shown by its docs, its own tests or a test of ours                                                                                |
| Security record    | No open critical advisory, past advisories fixed promptly, and it passes our release-age and advisory checks                      |

When two packages pass, we will pick the one with fewer dependencies and the simpler API. We will call a package
directly and add a thin adapter only where unset needs its own wiring, never just to rename the package's API.

A pull request that adds hand-built code for a problem packages commonly solve will say which built-ins and packages
were checked and why none fit. Reviewers will ask for it when it is missing.

## Exceptions

We may write our own code when no built-in or proven package solves the problem, when every candidate brings far more
than the problem needs, or when the code is unset's own product logic. The author records in the pull request which
candidates were checked and why each did not fit. An exception that will last, or that others will copy, gets its own
record.

Three such exceptions stand. The SSRF guard stays ours, because no proven guard works with Bun's fetch: every call to an
outside address goes through one guarded fetch, with no HTTP client on top. The structured JSON logger in
`packages/server-kit` stays ours too, because deciding which events and fields are safe to log is unset's own rule.

The third ends once it can. A small client of ours (`apps/api/src/libs/tap/consume.ts`) reads public records from Tap in
place of the official `@atproto/tap`, until that one passes two cases. Version 0.4.29 fails both:

1. Tap sends a change of an account's status with an empty handle when it does not know the handle. The client must
   confirm it or hand it to us. The official one can do neither, so Tap holds back every later change of that account.
2. The client must connect again after Tap closes the connection in the ordinary way, or answers 401 or 503. The
   official one stops for good.

We try each new version against both, and take it when it passes.

## Consequences

Less code of our own to test and secure, and code that reads like each tool's docs. In exchange there are more
dependencies to keep updated; Renovate, the 72-hour release-age check and the advisory check already cover them.
Hand-built code already in the repo is checked against this rule and replaced through ordinary pull requests where a
package fits. The pull request template gets one line asking what was checked. Swapping a package later costs more
than editing our own code, which the checks above are meant to keep rare.

## Alternatives considered

Writing our own by default: rejected, it produced the duplicated work this record answers. Any package, no checks:
rejected, an unmaintained or badly licensed package costs more than code we write. A fixed list of approved packages:
rejected for now, it slows ordinary work and the checks do the same job. [docs/toolbox.md](../toolbox.md) lists
candidates already weighed, as a starting point, not an approved list.

## Revisit when

A package adopted under this rule is abandoned, or costs more work than the code it replaced, more than once.

## Examples

Choices that follow this order (2026-12-15, corrected 2026-12-23). A row can be a target:
[what binds today](../current-status.md#rules-that-are-changing) says when each one lands.

| Need                          | Choice                           | Step                  |
| ----------------------------- | -------------------------------- | --------------------- |
| Small helpers                 | Built-ins first, then es-toolkit | 1, then 2             |
| HTTP client                   | Bun's fetch behind our guard     | 1                     |
| Ordinary Valkey access        | Bun's built-in Redis client      | 1                     |
| Background jobs               | BullMQ (ioredis only for it)     | 2                     |
| JWTs and keys                 | jose                             | 2                     |
| atproto handle and DID lookup | @atproto-labs/identity-resolver  | 2                     |
| Public records from Tap       | Our own small client, for now    | 3, recorded exception |
| Logging                       | server-kit's structured logger   | 3, recorded exception |
| SSRF guard                    | Our own                          | 3, recorded exception |

Ky and Hatchet are options in the [toolbox](../toolbox.md), not choices: nothing needs them today.

## Sources

- [Bun's Redis client](https://bun.com/docs/runtime/redis) and
  [BullMQ connections](https://docs.bullmq.io/guide/connections)
- Repo template and folder rules: `docs/decisions/template.md` and `docs/decisions/README.md`
- Release-age check: `bunfig.toml` and `scripts/release-age.ts`
- [SvelteKit configuration: csp](https://svelte.dev/docs/kit/configuration#csp)
