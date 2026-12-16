# 0021. Bun runs and installs; each app tests with its framework's documented runner

Status: proposed. Date: 2026-12-15.

## Context

One runtime and package manager keeps installs, scripts and server code the same everywhere. SvelteKit apps are built by
Vite, and SvelteKit's own setup tool adds Vitest for unit tests and Playwright for end-to-end tests, so web code is
tested the way its docs show. Server code runs on Bun, whose built-in test runner needs nothing extra, and Elysia's docs
test with bun:test and app.handle(). Using each framework's own runner means its docs and examples work as written.

## Decision

We will use Bun as the package manager and as the runtime for our server code. We will build the SvelteKit apps with
Vite. We will test server code and packages with bun test, the SvelteKit apps with Vitest under Node, and each app's
end-to-end flows with Playwright inside that app's folder.

## Exceptions

None expected.

## Consequences

There are two unit test runners, each the one its framework documents. Test helpers shared by both must avoid one
runner's own features. This replaces org-0020's point that web is tested with bun test.

## Alternatives considered

bun test for everything: rejected, SvelteKit's tooling and component testing are documented on Vitest. Vitest for
everything: rejected, it adds a tool that Bun already covers for server code.

## Sources

- SvelteKit, [Integrations](https://svelte.dev/docs/kit/integrations): sv add vitest and playwright.
- Bun, [Test runner](https://bun.com/docs/test).
- Playwright, [Getting started](https://playwright.dev/docs/intro).
