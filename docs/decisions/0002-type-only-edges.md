# 0002. Type-only imports may form cycles and reach the API app

Status: proposed. Date: 2026-12-14.

## Context

Every workspace now runs the same dependency-cruiser rules (`.dependency-cruiser.shared.cjs`), with `no-circular` as
an error and no relative import into another app. Two kinds of edge break those rules as written but cannot fail at
run time, because Bun drops `import type` before the code runs:

- Five cycles in which at least one step is a type import: `apps/web/src/lib/server/note.ts` and `timing.ts`;
  `apps/chat-door/src/domain/passkey.ts` and `browser.ts`; `apps/chat/src/core/chat.ts`, `door.ts` and
  `passkey-unlock.ts`.
- Web's backend client imports the API's published `Routes` type (`@unset-sh/api/app`) so Eden can type its calls.
  org-0020 §5 allows this one link from web to the API app.

## Decision

`no-circular` refuses a cycle only when every step in it is a run-time import
(`viaOnly: { dependencyTypesNot: ["type-only"] }`, dependency-cruiser 18.7.2). A cycle with one type-only step passes.

Web may import `@unset-sh/api` by package name, type-only, from `src/lib/server/backend/` and nowhere else
(`sdk-home:@unset-sh/api` and `api-type-only` in `apps/web/.dependency-cruiser.cjs`). No other workspace imports an
app.

These are departures from two structure rules: S6 (no cycles) for type-only cycles, and S5 (nothing imports an app)
for web's Eden import.

## Consequences

- The five type-only cycles stay where they are; no file moves for a change of no behaviour.
- A cycle that does exist at run time still fails the check, in every workspace.
- The rule relies on the parser marking type imports. Both parsers in use (swc for API, chat and the workers; the
  TypeScript compiler for web and the root) do; the fixture tests in `scripts/boundaries.test.ts` and each app's
  `scripts/boundaries.test.ts` fail if that stops.
- Type-only cycles can still make two files harder to read apart. That cost is accepted.

## Alternatives considered

- Move the shared types into a third file in each case: five edits for no change at run time.
- A separate types package for the API's `Routes` type: a new package to build and publish, with the same coupling.

## Revisit when

- A type-only cycle grows a value import, or a new one appears outside the five above.
- Web needs more from the API than its `Routes` type, or a second workspace wants to import an app.
