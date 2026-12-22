# Visibility levels

Apply the [root instructions](../../AGENTS.md). This package holds one thing: the visibility levels of pages and cards
(`src/visibility.ts`), which level is stricter, and which level a card has on its page. The API enforces them and web
shows them, so both read the same rules. It has no dependencies.

`may()`, the port that decides who may do what, is the API's: `apps/api/src/domains/authz`, decided from Postgres. Its
rules are under [who may do what](../../apps/api/docs/domains.md#who-may-do-what).

## Local rules

- The stricter level wins, and a value that is not a level counts as `owner-only`.
- A new level changes the page lexicons, the API's decisions and web's choices together, and needs Alex's word.
- Whether someone is a follower, friend or chosen person is not decided here: the spaces on the owner's PDS do that.

## Completion checks

Run `bun run check` here for types and `bun test packages/authz` from the root. `bun run mutation` measures these tests.
