# 0019. SvelteKit starts trusted traces

Status: proposed. Date: 2026-12-15, corrected 2026-12-22.

## Context

When something fails, a developer needs one trace that follows a request through web, the API and its jobs.
OpenTelemetry is the standard for this, and a collector can send traces anywhere. This record first had Traefik start
the trace. Traefik reads the trace context a request carries and starts its span before any middleware runs, so
removing the headers in middleware is too late to stop an outsider from choosing the trace's parent and sampling.
Trace headers sent from outside could tie requests together, change what we sample or flood our traces. SvelteKit
supports OpenTelemetry itself and is the first of our own code a page request reaches.

## Decision

We will start each trace in SvelteKit, as a fresh root, and send traces to an OpenTelemetry collector. We don't trust
trace headers from outside: Traefik removes `traceparent`, `tracestate` and `baggage` on every public route, error
handlers included, and SvelteKit ignores any that remain. We pass trace context only between our own services, never to
outside sites.

Traefik stays the only public door and gives access logs and metrics, not traces. The request ID it makes for every
request stays the reference a member can quote in a report.

## Exceptions

None expected.

## Consequences

One trace from web through the API, started only by us. Time spent at the edge, and errors that never reach web, show
in Traefik's logs and metrics, not in a trace. Other public routes, such as the agent endpoints, need the same header
removal. The collector is one more service to run. No process exports traces yet
([what changes, and when](../current-status.md#rules-that-are-changing)).

## Alternatives considered

Starting at Traefik (this record's first version): rejected, for the reason above. Trusting visitors' trace headers:
rejected, they come from outside. Quoting the trace ID to members: rejected, the request ID exists before web runs, so
it also covers errors web never sees.

## Sources

- SvelteKit, [Observability](https://svelte.dev/docs/kit/observability): server tracing and `instrumentation.server.ts`.
- OpenTelemetry, [Context propagation](https://opentelemetry.io/docs/concepts/context-propagation/): don't trust context
  from outside.
- Traefik, [Headers](https://doc.traefik.io/traefik/reference/routing-configuration/http/middlewares/headers/): removing
  request headers. Its [entry point code](https://github.com/traefik/traefik/blob/v3.7.21/pkg/middlewares/observability/entrypoint.go)
  reads the incoming context first.
- W3C, [Trace Context](https://www.w3.org/TR/trace-context/): the traceparent and tracestate headers.
