# How plugin runs are contained

A plugin's backend runs in the plugin runner, never in the API. This page says what holds each run in, what does not
yet, and how production will hold it in on k3s, as decided in the 2026-12-07 review (plugins in workerd isolates
inside k3s, no Docker socket).

One process per package and callbacks over HTTPS are today's design, until N06. After it each run has its own process and
its callbacks use the run's WebSocket ([what changes, and when](../../../docs/current-status.md#rules-that-are-changing),
[0014](../../../docs/decisions/0014-plugins-are-approved-packages-run-in-isolation.md)). The k3s section below predates that
choice: production work revisits its pod per package, and the isolation it asks for stays the minimum.

## What runs a call

The API reads a plugin's package from the package store (RustFS bucket `plugin-packages`), each file by the SHA-256 of
its bytes, and refuses bytes that do not match. It sends the bundled backend module to the runner over one WebSocket
per run, with a run token: 256 random bits that Core maps to the member, the package, the operations granted when the
run began, and the run's deadline (timeout plus `RUN_GRACE_MS`), and forgets when the run ends. The runner sends each Core call the plugin makes to Core over
HTTPS (`POST /plugin-calls` on the API's own plugin-call listener, `PLUGIN_CALLS_PORT`), with the token as its bearer
credential and only the operation and its input as the body, and never hands the token to the isolate, so plugin code
holds no session and no token. The runner trusts only the CA in `CORE_CA_FILE` and presents no client certificate; plain
HTTP is allowed only to loopback, for tests. Core reads who the plugin acts for from the token alone, and on every call
also checks the member's installation record, OpenFGA's copy of it, and the member's own permission. Each call has a
deadline on both sides (5 seconds in Core, 6 in the runner), each token a budget of `MAX_CALLS` calls, and the listener
a cap on calls in flight. The same path serves workerd pods and remote backends; the token store stays in the API
process until the API has replicas.

The runner keeps one workerd process per package. Each run gets a new, unnamed isolate
loaded through workerd's Worker Loader with no bindings and `globalOutbound: null`: no network, no file system, no
environment. Its only way out is the RpcTarget the host worker hands it for that run. A run past its deadline, or
cancelled, kills its package's process, which ends that package's other runs in flight and no one else's (they end
`crashed`). The runner runs at most `MAX_RUNS` (8) at once and at most `MAX_PER_PLUGIN` (4) of one package, so one
package cannot take every slot; a run past either answers `unavailable`.

## The gap the process closes

Open-source workerd enforces no CPU or memory limit on an isolate (`single-tenant-policy.h`, workerd 1.20261202.1). A
run that spins holds its whole process until the deadline, and one that allocates can crash it. So the unit of
containment is the process, and the limits come from whatever runs the process:

| Where           | Unit                      | Limits                                                                                     |
| --------------- | ------------------------- | ------------------------------------------------------------------------------------------ |
| Staging (today) | One runner container      | `mem_limit` 512 MiB and `pids_limit` 256 shared by every package's process; read-only root |
| Production      | One pod per package (k3s) | CPU and memory requests and limits per pod, so one plugin cannot starve another            |

On staging, a plugin that exhausts the container's memory takes down the other plugins' runs with it. That is accepted
for first-party plugins on a test VM, and is why marketplace plugins wait for production's pods.

## Production on k3s

- **A pod per package.** The runner becomes a small scheduler: for each package it keeps (or starts) a pod running
  workerd with that package's host worker, and sends runs to it over the cluster network. The pod has a
  `resources.limits` of CPU and memory sized from the package's manifest within Core's caps, a read-only root
  filesystem, `runAsNonRoot`, all capabilities dropped, `seccompProfile: RuntimeDefault`, and no service account token.
- **No network but the runner.** A NetworkPolicy denies all egress from plugin pods and allows ingress only from the
  runner. workerd's `globalOutbound: null` is the first wall; the NetworkPolicy is the second.
- **An outer sandbox for marketplace plugins.** The review asks for Coworkerd-style hardening; this page reads that as
  what Cloudflare layers around isolates for untrusted code
  ([Safe in the sandbox](https://blog.cloudflare.com/safe-in-the-sandbox-security-hardening-for-cloudflare-workers/)):
  a process sandbox around the runtime, and untrusted tenants kept apart from trusted ones. Here that is a gVisor
  (`runsc`) `RuntimeClass` for pods of plugins Unset did not write, and those pods on nodes apart from Core's. Confirm
  the reading before building it.
- **Scale with demand.** Pods are started on a package's first run and stopped after an idle period; a busy package can
  have more than one pod. Runs per member stay capped by the API (`MAX_RUNS_PER_MEMBER`).
- **No Docker socket anywhere.** The runner needs only the Kubernetes API, with a Role limited to creating and deleting
  pods carrying the plugin label in the plugins namespace.

## Sockets and output

workerd talks to the runner over unix sockets in a private directory: the host worker listens on one, and calls back on
another, which answers only a run id the runner issued. Socket names are short, since a unix socket's path is limited
(104 bytes on macOS, whose temporary directory is long).

workerd's output can carry what a plugin logged about a member, so it is dropped, except that a process that never
started reports why. With `debug`, for a developer's own machine, a failed run's error and everything workerd prints,
the plugins' console output included, go to the report.

## What a plugin is given

A plugin never handles a session or a token of the member's. Core decides every call from the installation the run
was started for; nothing the plugin sends says who it acts for. Its UI page is served from the package by hash, under a
sandbox CSP with no origin and no network, and kept by the member's browser as immutable.

## What needs Alex

- A k3s cluster (or a node joined to one) for the plugins namespace, and the gVisor runtime on its nodes.
- The two package-store keys on each environment (staging README, "Chat and PDS" secrets table).
