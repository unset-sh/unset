# How plugin runs are contained

A plugin's backend runs in the plugin runner, never in the API. This page says what holds each run in, what does not
yet, and how production will hold it in on k3s, as decided in the 2026-12-07 review (plugins in workerd isolates
inside k3s, no Docker socket).

It describes the source. Staging pins the runner by image digest
([`unset.override.yaml`](../../../deploy/environments/staging/unset.override.yaml)), and the digest pinned there
predates one process per run, so staging does not yet run what this page describes.

## What runs a call

The API reads a plugin's package from its own image (`PLUGIN_SOURCE=bundle`, as on both stagings) or from the package
store (RustFS bucket `plugin-packages`), each file by the SHA-256 of its bytes, and refuses bytes that do not match. It
opens one WebSocket to the runner for the run and sends the bundled backend module and the input. Each call the plugin
makes to Core comes back on that socket as an operation and its input, numbered, and Core's answer goes out on it. The
outcome is the last message.

The socket is what authenticates a call. The API opened it for one run and keeps, in its own memory, who that run acts
for, the operations granted when it began, its deadline and its call count. No message can name a run, a member or a
plugin, and there is no token to steal or replay. On every call Core also reads the member's installation record, asks
`may()` about the grant and about the member's own permission, and checks last that the run has not ended meanwhile. A
call has 5 seconds in Core (6 in the runner) and 32 KiB, a run has `MAX_CALLS` calls, and an API process works on 32 at
once, at most 4 of them for one member (`MAX_CALLS_PER_MEMBER`); a member's next call waits within its 5 seconds.

A write that has to wait its turn (stored values, bookmarks) is checked again when its turn comes, right before it is
made. A read is checked again once it has its value, right before that is handed over. A removal deletes in the same turn, so a write is either refused or deleted with the rest. A member whose erasure
has begun has no installation to read, so no run starts for them and a running one is refused every call.

A call past its 5 seconds is answered `unavailable`, and its work is told to stop: it begins no further step. A request
already sent to a store or a PDS is not taken back, since cutting it off would not say whether it was done, and would
end the write's turn while the store may still be applying it. The call keeps its place among the 32, and among the member's 4, until its work ends,
or for 30 seconds (`CALL_HOLD_MS`). Then the place is given back whatever the work does, and `plugin.call` is logged
with the reason `abandoned`. Regular ones mean something Core calls has no time limit of its own.

The runner gives each run a private folder, a callback socket in it, and a workerd process with an empty environment. The
process holds the trusted host worker, which loads the plugin into one new isolate through workerd's Worker Loader with
no bindings and `globalOutbound: null`: no network, no file system, no environment. The isolate's only way out is the
RpcTarget the host worker hands it, whose calls arrive on that run's callback socket.

A run ends when the plugin answers, throws, passes its deadline, crashes, or the API closes the socket. Each time the
runner kills the process, waits for it to exit, and removes the folder, before it answers and frees the slot. It takes
`MAX_RUNS` (4) runs at once and `MAX_PER_PLUGIN` (2) of one package. One more waits its turn,
first come first served, for `PLACE_WAIT_MS` (4 s) at most and with at most `MAX_WAITING` (16) others, 8 of one package. Then it answers `unavailable`,
which the plugin's own page receives and has to show the member. A member has one run at a time (`LIMITS.runsAtOnce`), fewer than a
package has places, so nobody alone keeps a package from the others. An event
whose member has a run going is put back in its queue, where it holds neither a place nor a worker.

On SIGTERM the runner takes no more runs, which answer `unavailable`, and lets those under way finish: 11 seconds, one
more than a run may take. Then it ends what is left. The whole stop takes 15 seconds at most. Meanwhile `/health` answers
503, so Kubernetes sends it nothing new, and `/health/live`, the only check that may restart it, still answers 200. The
image's own check asks `/health` too: Docker marks a container that fails it as unhealthy and does not stop it.

## Threats

A plugin's code is taken to be hostile, or to have a bug that looks the same.

| A run tries to                                          | What stops it                                                                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Act as another run, member or plugin                    | The socket a call arrives on decides whose it is; nothing in the call is read for that                                         |
| Read another run's data                                 | A process, isolate and folder per run, all gone before the slot is used again                                                  |
| Call Core after it ended, was cancelled or revoked      | The runner drops calls once a run is over; Core denies them; a grant is read again on every call                               |
| Reach the network, a file, the environment or a program | The isolate has none; behind it an internal network with only the API, a read-only root, uid 65532, no capabilities, no secret |
| Hold the runner by spinning, stalling or endless work   | The deadline kills its process; the other runs have their own                                                                  |
| Exhaust memory                                          | The container's limit: with no swap; the kernel kills the largest process, which is that run's                                 |
| Flood Core or the logs                                  | `MAX_CALLS` counted in the runner and in Core; output is read and dropped                                                      |
| Leave something behind                                  | The kill and the folder's removal; if the runner itself is killed, the container's processes and tmpfs go with it              |

What this does not stop:

- **An escape from workerd.** Its README says it "is not a hardened sandbox". Code that broke out of V8 would run as the
  runner's own user, able to read other runs' folders and signal their processes. The container, without secrets or a
  network, is what holds it then. That is why only approved packages run.
- **One run taking the container's memory or CPU.** Nothing caps a single run's share: open-source workerd enforces no
  CPU or memory limit on an isolate (`single-tenant-policy.h`, workerd 1.20261202.1), and a cgroup per run needs rights
  this container does not have. Beside a run that spins, others are slower; beside one that fills memory, they wait
  until it is killed.
- **Members who work together.** Two whose data servers answer slowly can fill one package's places, and four all of
  them, for up to ten seconds a run. Others then wait in turn with them, and some are answered `unavailable`.
- **A plugin's page that reaches out by WebRTC.** The page runs in the member's browser, not here, and no browser policy
  covers it: see [Known limits](../../../docs/plugins.md#known-limits).
- **A taken-over runner filling the API's memory.** The API reads no message over 2 MiB and no call past `MAX_CALLS`, but
  Bun 1.5.0's WebSocket client has no limit to set and holds a message of up to 128 MiB, compressed or not, before the API
  can look at its length. Each run has one connection, and a runner holds four at once.
- **Another caller on the `plugins` network.** The runner accepts whoever reaches it, which is the API alone. The run
  travels unencrypted on that internal network.

## Limits and what they hold

| Where           | Unit                 | Limits                                                                                                         |
| --------------- | -------------------- | -------------------------------------------------------------------------------------------------------------- |
| Staging (today) | One runner container | `mem_limit` 512 MiB without swap, `cpus` 0.5 and `pids_limit` 256, shared by at most four runs; read-only root |
| Production      | Open                 | At least what the k3s section below asks for, for each run or package                                          |

A run that does nothing is about 12 MiB of its own memory and 11 threads; the runner with four of them measured under
100 MiB and 60 threads on arm64.

## Production on k3s

This plan was written when one process served each package. It is reworked for a process per run when production is
planned; the isolation it asks for stays the minimum.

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

workerd and the runner talk over two unix sockets in the run's folder: the host worker listens on one and calls back on
the other. Both are named relative to that folder, since a unix socket's whole path is limited (104 bytes on macOS, whose
temporary directory is long).

workerd's output can carry what a plugin logged about a member, so it is dropped, except that a process that never
started reports why. With `debug`, for a developer's own machine, a failed run's error and everything workerd prints,
the plugins' console output included, go to the report.

## What a plugin is given

A plugin never handles a session or a token of the member's. Core decides every call from the installation the run
was started for; nothing the plugin sends says who it acts for. Its UI page is served from the package by hash, under a
sandbox CSP with no origin, inside a wrapper page that lets it navigate nowhere else, and kept by the member's browser
as immutable. WebRTC is the one way out that policy does not close.

## What needs Alex

- A k3s cluster (or a node joined to one) for the plugins namespace, and the gVisor runtime on its nodes.
- The two package-store keys on each environment (staging README, "Chat and PDS" secrets table).
