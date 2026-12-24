# 0036. One pod may ask the health answers

Status: proposed. Date: 2026-12-23.

## Context

The API and the indexer say in their health answer whether somebody has to act: how long work has waited, whether the
queue answers, how many days a certificate has left. `attention.ts` reads it and fails when someone must act. The
answer is plain HTTP on the container's loopback, because the listener beside it asks for a client certificate and a
probe should have none. Compose's scheduler runs the command inside the container. A Kubernetes CronJob runs in a pod
of its own, which cannot reach another pod's loopback.

## Decision

We will let the listener be opened by a setting, `PROBE_HOST`, which stays `127.0.0.1` unless an environment says
otherwise. On K3s it is `0.0.0.0`, and the network rules let only the pod `attention` in, on that port.

The answer holds counts, days and a status, and no name or identifier. The listener knows two paths, reads no body and
changes nothing.

## Consequences

Whether other pods can read the counts now depends on the network rules, which this environment already depends on for
its databases. Traffic to it is not encrypted between the nodes. Any other environment keeps the loopback until it sets
`PROBE_HOST` itself.

## Alternatives considered

- **A CronJob that runs the command inside the containers.** It needs a Kubernetes login that may run anything in the
  API's pods, which hold the API's secrets. Rejected.
- **Ask over the API's mutual TLS.** The pod would hold a client certificate, with which it could call the whole API.
  Rejected.
- **A second container in each pod that asks from time to time.** It keeps the loopback, but its failure shows nowhere
  except in its log or as a pod that is not ready, which takes the API out of service. Rejected.
