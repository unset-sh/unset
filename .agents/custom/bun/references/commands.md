# Commands

Forms below are the ones this repository uses. Flag details stay on the linked doc page and on `bun <command> --help`.

| Intent                        | Command                                           | Doc                                                            |
| ----------------------------- | ------------------------------------------------- | -------------------------------------------------------------- |
| Confirm the binary            | `bun --version`, then compare with `.bun-version` | <https://bun.com/docs/guides/util/upgrade>                     |
| Install from the lockfile     | `bun install --frozen-lockfile`                   | <https://bun.com/docs/pm/cli/install>                          |
| Fail if the lockfile is stale | `bun ci`                                          | <https://bun.com/docs/pm/cli/install>                          |
| Repository validation         | `bun run check`                                   | Root `package.json`. This is not the type checker.             |
| Type check                    | `bun check --no-script`                           | <https://bun.com/docs/runtime/check>                           |
| Format                        | `bun fmt` or `bun run format`                     | <https://bun.com/docs/format>                                  |
| Format check, no writes       | `bun fmt --check`                                 | <https://bun.com/docs/format>                                  |
| Lint                          | `bun run lint`                                    | Repository ESLint script                                       |
| Product tests                 | `bun test` or `bun test <path>`                   | <https://bun.com/docs/test/index>                              |
| Web tests                     | `bunx --bun vitest` from `apps/web`               | <https://bun.com/docs/test/index> does not replace Vitest here |
| Why a package is present      | `bun why <pkg>`                                   | <https://bun.com/docs/pm/cli/why>                              |

`bun check` without `--no-script` runs the root `check` script, because that script exists. `bun fmt` runs the formatter, because this repository has no `fmt` script.

Do not run `bun upgrade`, `bun update`, `bun add`, or `bun audit fix` as part of an unrelated change. Each one changes the installed Bun or the lockfile. `bun audit` without `fix` only reports.
