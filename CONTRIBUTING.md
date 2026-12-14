# Contributing to Unset

Outside code contributions are not accepted for now. Issues that report a bug or a security problem are welcome;
security reports follow [SECURITY.md](SECURITY.md). The rest of this page is for people and agents working on
Unset for Alex.

## Find your way

- [docs/README.md](docs/README.md) maps the apps, packages and services, and says where each change belongs.
- [docs/adding-a-feature.md](docs/adding-a-feature.md) lists the steps a new feature needs (lexicon, API route,
  authorization, error catalog, OAuth scope, web page).
- [docs/testing.md](docs/testing.md) says how to run the tests and which ones need Postgres, Valkey or OpenFGA.
- [docs/configuration.md](docs/configuration.md) and [docs/env/](docs/env) list the settings each app reads.
- Each folder's `AGENTS.md` holds the rules for that folder; the root [AGENTS.md](AGENTS.md) holds the shared ones.

Development runs against staging rather than a full stack on a laptop. Tests use the disposable services in the
root `compose.yaml`.

## Make a change

1. Cut a branch named `claude/<task>`, `cursor/<task>` or `codex/<task>` from the latest `staging`.
2. Keep one purpose per pull request, small enough to review in one sitting.
3. Run `bun run format` and `bun run check` before you open the pull request, and report only the checks you ran.
4. Open the pull request into `staging` with the sections of
   [the template](.github/pull_request_template.md) and exactly one `kind:*` label. It lands through the merge
   queue.

A bug fix comes with a test that fails before the fix. A choice that is costly to reverse (a data model, a public
contract, a boundary) gets a decision record in [docs/decisions/](docs/decisions/README.md). To depart from a rule,
say which and why in the pull request, as [AGENTS.md](AGENTS.md) describes. A change is approved when it clearly
improves the code's health, even if it is not perfect.

Commit subjects are a capitalised imperative of at most 72 characters with no trailing period and no
Conventional Commits prefix. The body says what changed and why.

## Code comments

A few short comments help where the code cannot say it: a line at the top of a file on what it is for, a note above a
function, an edge case or a protocol quirk. Comments describe; they do not give orders to whoever reads them next.
Cite documentation and reasoning in the pull request rather than in the code, and keep longer explanations in
`docs/` or the folder's own docs. Lint directives and the `shortcut:` ledger entries stay as they are.

## Database migrations

Migrations are expand or contract ([apps/api/docs/drizzle-migrations.md](apps/api/docs/drizzle-migrations.md)).
An expand migration keeps the previous release working. A contract migration does not, and restoring an older image
does not undo it: there are no down migrations, so reversing one needs a new migration or a database restore.

## Licence

Unset is licensed under the GNU Affero General Public License v3.0 only. Third-party work keeps its own licence.
