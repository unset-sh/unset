# 0019. Tracing comes from Traefik and OpenTelemetry

Status: proposed. Date: 2026-12-15.

## Context

When something fails, a member or a developer needs one ID that follows a request through Traefik, the API and the
workers. OpenTelemetry is the standard for this, Traefik supports it built in, and a collector can send traces anywhere.
A separate request-ID plugin would duplicate a standard. Traefik continues any W3C trace context a request carries and
follows its sampling choice, so trace headers sent from outside could tie requests together, change what we sample or
flood our traces.

## Decision

We will start traces with Traefik's built-in OpenTelemetry tracing and send them to the OpenTelemetry collector. We will
remove the traceparent, tracestate and baggage headers from outside requests at the Pangolin gate, and pass trace
context only between our own services. The API will return the trace ID in a response header so a member can quote it in
a report. We will not use a separate request-ID plugin.

## Exceptions

None expected.

## Consequences

One tracing system end to end, started only by us. The collector is one more service to run.

## Alternatives considered

A request-ID plugin: rejected, a non-standard piece doing a standard job. Trusting visitors' trace headers: rejected,
they come from outside.

## Sources

- Traefik, [Tracing](https://doc.traefik.io/traefik/observe/tracing/): OpenTelemetry export and parent-based sampling
  from incoming trace context.
- W3C, [Trace Context](https://www.w3.org/TR/trace-context/): the traceparent and tracestate headers.
