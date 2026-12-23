# Config and observability rules

Read this before adding a setting, a log line or a `catch`. `packages/server-kit` already provides the config loader,
the `Secret` type, the JSON logger and the health probe.

## Config

- Settings that change between environments come from environment variables. One variable per behaviour.
- Each process reads its settings once at start, through its config module (built on `@unset-sh/server-kit`), checked
  against a schema and frozen. Code elsewhere never reads `process.env` or `Bun.env`.
- A missing or invalid setting stops the process at start, naming the setting, never its value.
- [docs/env](../env/) lists every variable of each app, generated from its config by `scripts/env-tables.ts`. Bun's
  automatic `.env` loading is off in production.

## Secrets

- Never in code, images, logs or test fixtures that look real. Secrets arrive as files (`<KEY>_FILE`) that the
  operator places.
- In code a secret is a `Secret`: printing it gives `[secret]`, and only `reveal()` gives the value.
- Gitleaks runs in CI's scan job and in `sh scripts/scan/scan.sh`. A leaked secret is rotated, not just deleted.
- Test: the repo could go public tomorrow and nothing would need rotating.

## Logs

- One JSON line per event on stdout, through server-kit's logger. No `console.log` in app code.
- Each line carries time, level, event, service and the request and trace IDs. Level names follow OpenTelemetry;
  server-kit's logger has `info`, `warn` and `error` today, and DEBUG and FATAL come when a process needs them.
- Always log sign-ins, permission refusals, failed validation and errors. Never log secrets, tokens, IP addresses or
  free text from members.

## Errors

- Every `catch` does one of three things: handles the error with a comment saying why that is safe, rethrows it with
  context, or logs it at ERROR.
- The API has one global Elysia error handler that turns errors into problem responses. An unhandled error logs at
  ERROR and stops the process.

## Traces

- Trace context from outside (`traceparent`, `tracestate`, `baggage`) is never trusted. This binds today: no process may
  continue a trace, or decide what to sample, from headers an outsider sent, and the public edge must remove them before
  any process reads trace context. Both stagings' Traefik does so at every entry point (`no-outside-trace`,
  `scripts/edge-trace-headers.test.ts`). Check that removal at the edge in use first; don't assume it.
- No process exports traces yet (until L3, [what changes](../current-status.md#rules-that-are-changing)). Until then
  the request ID Traefik makes ties log lines together.
- The target is [0019](../decisions/0019-sveltekit-starts-trusted-traces.md): SvelteKit starts the trace, each of our
  processes passes the context on to the next, and Traefik is the edge that removes the outside headers.
- Route handlers are named functions, so spans have readable names.

## Health checks

- Every long-running process answers health checks, on a listener the platform can reach.
- `GET /health` is readiness: the process can serve now. It answers 503 until its dependencies are up.
- `GET /health/live` is liveness: the process runs. Server-kit's probe answers it without asking any dependency.
- Only liveness may restart a process. A database that is away comes back no sooner for a restart.
- A worker loop keeps a heartbeat, so a stuck loop reads as down.

## What to watch

- The four golden signals per service: traffic, errors, latency and saturation.
- Alerts fire on what members feel (errors, slow pages), not on causes. Dashboards and alert rules live in the repo.
