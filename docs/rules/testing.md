# unset rules: testing

Dec 14, 2026 · @Alex

## How to use these rules

These rules are strong defaults for every package in the monorepo, written from expert sources without looking at the current code. Each rule has a number (T1, T2…) so a review, a PR or an AI agent can cite it, and each points to its source at the end.

Two ideas sit under all of them:

- **Test the way it is used.** "The more your tests resemble the way your software is used, the more confidence they can give you." ([Kent C. Dodds](https://kentcdodds.com/blog/the-testing-trophy-and-testing-classifications))
- **Test what you don't want to break.** Google's Beyoncé rule: if you liked it, you should have put a test on it, including security, failure handling and performance ([Software Engineering at Google, ch. 11](https://abseil.io/resources/swe-book/html/ch11.html)).

Simplicity wins ties. When two ways of testing give the same confidence, pick the one with fewer moving parts.

## Test types and how much of each

Most tests by count are small unit tests, but every API route also gets a real integration test, and only a handful of journeys run end to end. Size follows Google's definitions: small runs in one process with no I/O or sleeps, medium may use services on localhost only, large runs the whole stack ([SWE at Google, ch. 11](https://abseil.io/resources/swe-book/html/ch11.html)).

| Type                | What it proves                                                                                       | Size   | Tool           | Rough share of tests |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ------ | -------------- | -------------------- |
| Static              | Types and lint, incl. no floating promises                                                           | none   | tsc, linter    | Every file           |
| Unit                | Pure logic: mappers, validators, permission helpers, lexicon parsing                                 | Small  | bun test       | About 70%            |
| Integration         | A route or XRPC method through the real handler, with real Postgres, Valkey, OpenFGA and a local PDS | Medium | bun test       | About 25%            |
| Authorization model | Every OpenFGA relation, allowed and denied                                                           | Small  | fga model test | Every relation       |
| End to end          | The few user journeys that define the product, in a browser                                          | Large  | Playwright     | About 5%, a handful  |

SvelteKit apps (today `apps/web`) run their unit and component tests with Vitest on Node, the runner SvelteKit sets up. Server code and packages use bun test.

The shares are a guide, not a quota. Google suggests 80/15/5 by count; Dodds puts the most weight on integration because it gives the most confidence per hour. These rules take both: cheap unit tests for logic, and at least one integration test for everything a user or another service can call.

- **T1 Push tests down.** Prove each behavior at the lowest level that can prove it. When an end-to-end test finds a bug and no lower test fails, add the lower test ([Fowler / Vocke](https://martinfowler.com/articles/practical-test-pyramid.html)).
- **T2 Every entry point has an integration test.** Each HTTP route and XRPC method is called through the real Elysia app with `app.handle(new Request(...))` or Eden Treaty, not a mocked handler ([Elysia docs](https://elysiajs.com/patterns/unit-test)).
- **T3 Avoid the ice cream cone and the hourglass.** Many end-to-end tests with few lower tests, or many unit and end-to-end tests with no integration layer, are both warning signs (SWE ch. 11).
- **T4 Test behavior through public APIs.** One behavior per test, arranged as arrange, act, assert. Check resulting state, not which internal calls were made. No loops or branches in a test body; a little repetition is fine if it reads clearly ([SWE ch. 12](https://abseil.io/resources/swe-book/html/ch12.html)).
- **T5 Real first, then fakes, mocks last.** Use the real Postgres, Valkey, OpenFGA and PDS in medium tests. Use a fake only for things outside the system, such as other people's PDSes or the PLC directory, and keep it next to the code it imitates. Mock only when nothing else works ([SWE ch. 13](https://abseil.io/resources/swe-book/html/ch13.html)).
- **T6 Fakes get a contract test.** A fake of an outside service has a contract test that runs the same calls against the real service, on a schedule rather than every PR ([Fowler, Contract Test](https://martinfowler.com/bliki/ContractTest.html)). Lexicons are the app's own contracts: responses are validated against their lexicon in integration tests.

## Where tests live and how they are named

Tests live next to the code they test, and the file name says what kind of test it is, so a person or an agent can tell from the path alone.

| Kind                      | Where                                                 | File name                    | Runner         |
| ------------------------- | ----------------------------------------------------- | ---------------------------- | -------------- |
| Unit                      | Beside the source file, in the same package           | `thing.test.ts`              | bun test       |
| Integration               | Beside the route or service it covers                 | `thing.integration.test.ts`  | bun test       |
| Authorization model       | Beside the OpenFGA model                              | `model.fga` and `*.fga.yaml` | fga model test |
| End to end                | `e2e/` inside each app, one file per journey          | `journey-name.e2e.ts`        | Playwright     |
| Shared fixtures and fakes | One internal package, for example `packages/test-kit` | Named for what they build    | Imported       |

- **T7 One suffix per kind.** Bun picks up `*.test.ts`, `*_test.ts`, `*.spec.ts` and `*_spec.ts` by default ([Bun docs](https://bun.com/docs/test/discovery)). Use only `.test.ts` for Bun. Playwright files use `.e2e.ts` with a matching `testMatch` and live in each app's `e2e/` folder; Bun's default patterns don't match `.e2e.ts`, so neither runner picks up the other's files.
- **T8 Names describe behavior.** The `describe` names the unit or route; each test name is a sentence about the behavior, such as `returns 403 when the viewer is not a member`. "A test's name should summarize the behavior it is testing" ([SWE ch. 12](https://abseil.io/resources/swe-book/html/ch12.html)).
- **T9 One home for test helpers.** Factories, the local PDS network, seed data and fakes live in the test-kit package, the way atproto keeps them in `dev-env` ([atproto](https://github.com/bluesky-social/atproto)). Packages don't copy each other's helpers.

## What runs in CI on every PR

This section states the target. What CI runs today, including that the browser tests do not run on pull requests, is in
[Running the tests](../testing.md#in-ci) and its [full-stack run](../testing.md#full-stack-run).

Every PR runs all five checks below, and a PR cannot merge unless all of them pass. Running end to end on every PR gives the author feedback directly, which Google prefers wherever the tests are hermetic enough ([SWE ch. 14](https://abseil.io/resources/swe-book/html/ch14.html)).

1. **Static:** typecheck the whole monorepo and lint, including `@typescript-eslint/no-floating-promises` ([Playwright best practices](https://playwright.dev/docs/best-practices)).
2. **Unit and integration:** `bun test` across all packages, with Postgres, Valkey and OpenFGA started as containers by the CI job. Run with `--randomize` so hidden order dependence shows up, and print the seed so a failure can be replayed with `--seed` ([Bun docs](https://bun.com/docs/test)). Bun's JUnit reporter feeds the CI report.
3. **Authorization model:** `fga model test` on every `.fga.yaml`, through OpenFGA's model testing action ([OpenFGA docs](https://openfga.dev/docs/modeling/testing)).
4. **End to end:** Playwright against the app built from the PR and a fresh local stack, on Chromium and Linux. `forbidOnly` is on in CI, so a stray `test.only` fails the run, and traces are kept on the first retry ([Playwright](https://playwright.dev/docs/best-practices)).
5. **Coverage report:** posted on the PR, focused on changed lines (see Coverage).

- **T10 The PR suite is hermetic.** Nothing in the five checks above reaches the public internet, a shared staging server, the real PLC directory or someone else's PDS.
- **T11 Bigger suites run on a schedule.** Other browsers, contract tests against real outside services and slow load tests run nightly or after merge, each with a named owner. Without an owner, "the test rots" ([SWE ch. 14](https://abseil.io/resources/swe-book/html/ch14.html)).
- **T12 A bug fix comes with a test.** The test fails before the fix and passes after it, the same rule atproto sets for its contributors ([atproto CONTRIBUTING](https://github.com/bluesky-social/atproto/blob/main/CONTRIBUTING.md)).
- **T13 Red main is fixed first.** When main breaks, the fix or the revert comes before new work; teams that act within minutes keep trust in the suite (SWE ch. 11).

## Hermetic test data and fixtures

Every test brings its own data and cleans up after itself, so tests pass in any order and in parallel. "A test should contain all of the information necessary to set up, execute, and tear down its environment" ([SWE ch. 11](https://abseil.io/resources/swe-book/html/ch11.html)).

- **T14 Fresh database per test file.** Run migrations once into a template database, then give each test file its own copy. atproto's test fixtures work this way: each network runs "on a copy of a template database" ([atproto dev-env](https://github.com/bluesky-social/atproto/tree/main/packages/dev-env)). Never share a mutable database between files.
- **T15 Isolate every other store too.** Each test file gets its own Valkey key prefix or logical database and its own OpenFGA store, and clears them in teardown. This follows the same rule as T14.
- **T16 A local atproto network, never the real one.** Integration and end-to-end tests run their own PDS and PLC in the test environment, as atproto's `dev-env` does. Playwright's advice is the same: "Only test what you control" ([Playwright](https://playwright.dev/docs/best-practices)).
- **T17 Factories, not big shared fixtures.** Build data with small factories that have sensible defaults, so each test states only the fields it cares about (SWE ch. 12). Seed through the app's own APIs where you can, because writing straight to tables skips the checks the real code does ([SWE ch. 14](https://abseil.io/resources/swe-book/html/ch14.html)).
- **T18 No hidden time or randomness.** Inject the clock and ID generators. Never `sleep` to wait: poll for the state change with a timeout, or use Playwright's web-first assertions, which wait on their own (SWE ch. 14, Playwright).
- **T19 End-to-end users are seeded, not shared.** Each Playwright test runs in its own browser context. Sign in once per role and reuse the saved `storageState`, rather than sharing one live account between tests ([Playwright](https://playwright.dev/docs/best-practices)).
- **T20 Synthetic data only.** No copies of production data or real accounts in tests or fixtures.

## Permission and security tests

Access is denied unless a test proves it should be allowed, and every route has a test that tries the wrong user. OWASP's rules are to "deny access by default" and to validate permission "on every request", backed by unit and integration tests for the authorization logic ([OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)).

- **T21 Test the OpenFGA model on its own** (OpenFGA and its model tests stay until N13, [what changes](../current-status.md#rules-that-are-changing)). Every relation in the model has at least one `check` that should be true and one that should be false, and every object type the app lists has a `list_objects` test. "Every OpenFGA model should be tested before deployment" ([OpenFGA docs](https://openfga.dev/docs/modeling/testing)).
- **T22 A permission matrix per route.** For each route, one integration test runs the same request as each kind of actor: signed out, another user, member, owner and admin, and checks allow or deny for each. Write it as a table of cases with `test.each`, so adding a role is one line.
- **T23 New routes can't skip the matrix.** One test lists every route the Elysia app registers and fails if any route has no entry in the matrix. This is our own guard, built on OWASP's "every request" rule.
- **T24 Lists don't leak.** For every list or feed, a test seeds an item the viewer must not see and checks it never appears in the response.
- **T25 atproto identity is tested hostile.** Expired, forged and wrong-audience tokens are rejected, and a user cannot write to a repo or record that belongs to another DID.
- **T26 Bad input stops at the edge.** Records and requests that break their lexicon are rejected with a clear error before any database or OpenFGA call.
- **T27 Tests don't replace a review.** Automated tests catch common access-control mistakes, but a security review or penetration test is still needed before big releases (OWASP).

## Flaky-test policy

A flaky test is a bug, and it is quarantined within a day and fixed or deleted within a week (both limits are our own defaults). Google defines one as "a test that exhibits both a passing and a failing result with the same code", and warns that as a suite nears 1% flakiness its tests "begin to lose value" ([Google Testing Blog](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html), [SWE ch. 11](https://abseil.io/resources/swe-book/html/ch11.html)).

- **T28 No silent retries.** `bun test` runs without `--retry` and no test sets `retry` to turn red into green. Rerunning "is only delaying the need to address the root cause" (SWE ch. 11).
- **T29 One retry in Playwright, to collect evidence.** End-to-end tests may retry once in CI so a trace is recorded. A test that passes only on retry shows as flaky in the report and gets an issue, the same as a failure.
- **T30 Quarantine with an owner.** A flaky test is skipped with a link to its issue and an owner. The issue is fixed or the test is deleted within a week. Quarantine is never permanent.
- **T31 Fix the cause.** The usual causes are fixed sleeps, shared state, real time and test order. T14 to T19 remove most of them, and `--randomize` finds order problems early.

## Coverage guidance

Coverage is used to find risky code with no tests, not as a score to hit. Google calls it "a lossy and indirect metric" and says "a lot of the value of code coverage data is to highlight not what's covered, but what's not covered" ([Google Testing Blog, 2020](https://testing.googleblog.com/2020/08/code-coverage-best-practices.html)).

- **T32 Look at changed lines in review.** The PR report shows which changed lines no test ran. Google treats 90% of changed lines as a good lower bound per commit; below that, the reviewer asks whether the uncovered lines matter.
- **T33 A low floor, not a high target.** Google's rough guide is 60% acceptable, 75% commendable and 90% exemplary for a whole codebase. Aim for commendable in the core and permission code. Don't chase the last few percent, and don't set a high per-file gate: Bun's `coverageThreshold` fails the run if any single file falls below it ([Bun docs](https://bun.com/docs/test/configuration)).
- **T34 Measure the right thing.** Count coverage from unit and integration tests only, not end to end, and leave generated lexicon code out with `coveragePathIgnorePatterns`. Google warns that coverage "only measures that a line was invoked, not what happened as a result" ([SWE ch. 11](https://abseil.io/resources/swe-book/html/ch11.html)).
- **T35 Check test strength where it counts.** Run mutation testing now and then on the permission and core packages, which Google suggests to find tests that run code without really checking it.

## When to break a rule

Any rule here can be broken when following it would make a test less clear, slower or weaker without adding confidence, as long as the exception is written down where the next reader will see it.

- **One file:** a short comment at the top of the test file, such as `// exception T22: this route is public by design`, and a line in the PR description.
- **Many files or a whole package:** a short ADR that names the rule, the reason and when to look at it again.
- **AI agents:** never break a rule silently. Name the rule and the reason in the PR description so the reviewer can agree or push back.
- **The same exception three times** means the rule is wrong. Change the rule instead of collecting exceptions.

## Sources

Pages read on 2026-12-14.

- [Software Engineering at Google, ch. 11: Testing Overview](https://abseil.io/resources/swe-book/html/ch11.html)
- [Software Engineering at Google, ch. 12: Unit Testing](https://abseil.io/resources/swe-book/html/ch12.html)
- [Software Engineering at Google, ch. 13: Test Doubles](https://abseil.io/resources/swe-book/html/ch13.html)
- [Software Engineering at Google, ch. 14: Larger Testing](https://abseil.io/resources/swe-book/html/ch14.html)
- [Google Testing Blog: Code Coverage Best Practices (2020)](https://testing.googleblog.com/2020/08/code-coverage-best-practices.html)
- [Google Testing Blog: Flaky Tests at Google and How We Mitigate Them (2016)](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html)
- [Ham Vocke on martinfowler.com: The Practical Test Pyramid](https://martinfowler.com/articles/practical-test-pyramid.html)
- [Martin Fowler: Contract Test](https://martinfowler.com/bliki/ContractTest.html)
- [Kent C. Dodds: The Testing Trophy and Testing Classifications](https://kentcdodds.com/blog/the-testing-trophy-and-testing-classifications)
- [Bun docs: test runner](https://bun.com/docs/test), [discovery](https://bun.com/docs/test/discovery), [configuration](https://bun.com/docs/test/configuration)
- [Elysia docs: unit test](https://elysiajs.com/patterns/unit-test)
- [Playwright: Best Practices](https://playwright.dev/docs/best-practices)
- [atproto CONTRIBUTING](https://github.com/bluesky-social/atproto/blob/main/CONTRIBUTING.md) and [dev-env README](https://raw.githubusercontent.com/bluesky-social/atproto/main/packages/dev-env/README.md)
- [OpenFGA: Testing Models](https://openfga.dev/docs/modeling/testing)
- [OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
