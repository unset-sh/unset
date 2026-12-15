# Server kit package

Apply the [root instructions](../../AGENTS.md). This package owns what every server process shares: the typed config
loader (`defineEntrypointConfig`, `bootOrExit`, `Secret`) and the one place that asks whether a process runs in dev or
test (`isDev`, `isDevOrTest`; the ast-grep rule `one-env-switch` refuses `UNSET_ENV ===` elsewhere), the Postgres keys every process that connects reads
(`postgresFields`, `poolFields`, `connectionOf`), the structured logger (`defineLogger`, `scrub`), and the request id one page view keeps
across web, the API and the plugin runner (`x-request-id`; `requestIdOf`, `withRequestId`, `requestIdHeaders`): a
line logged under `withRequestId` carries it as `reqId`, and how a service process ends (`onProcessEvents`: unhandled
errors logged, then exit 1; SIGTERM and SIGINT run the service's stop within a grace period), and reading an
untrusted request or response body up to a byte cap (`readCapped`, `BodyTooLargeError`). Each app
keeps only its own log events and error codes, in its `log/logger.ts`.

## Local rules

- Keep it free of any framework: Node built-ins only, so each app's boundary rules still hold.
- A secret never leaves a `Secret` except through `reveal()`, and no error or log names a value.
- A log line carries only allowlisted fields; a new field comes with its shape check and a test.

## Completion checks

Run `bun run check` here for types and `bun test packages/server-kit` from the repository root, then the API's and
web's config and log tests.
