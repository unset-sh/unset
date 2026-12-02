# Server kit package

Apply the [root instructions](../../AGENTS.md). This package owns what every server process shares: the typed config
loader (`defineEntrypointConfig`, `bootOrExit`, `Secret`) and the log scrubber (`scrub`). The API and web import it
through their own `config` and `log` folders.

## Local rules

- Keep it free of any framework: Node built-ins only, so each app's boundary rules still hold.
- A secret never leaves a `Secret` except through `reveal()`, and no error or log names a value.

## Completion checks

Run `bun run check` here for types and `bun test packages/server-kit` from the repository root, then the API's and
web's config and log tests.
