# Run DeepWiki-Open in the homelab

This runs community DeepWiki-Open with local Ollama on the approved CT631
`llm-01` host (`10.10.0.81`). The isolated project is
`unset-deepwiki-homelab`, installed in `/opt/unset-agent-services/deepwiki`.
It uses its own model and repository volumes. Unset's application dependencies
and the host's Docker, NVIDIA and firewall configuration are unchanged.

The deployed selection is `compose.yaml` + `compose.no-publish.yaml` +
`compose.cpu-homelab.yaml` + `openai/compose.yaml` + `openai/compose.private.yaml`,
with the `dedicated-ollama`
profile and `DEEPWIKI_OLLAMA_URL=http://ollama:11434`. **No host ports are
published.** The base file also runs Traefik as the tunnel proxy
(`traefik.yaml`); the tunnel targets that proxy. Ollama uses CPU18 only, a one-core quota
and no GPU attachment. Existing embeddings and retrieval stay local; the completed
private wiki used explicit source context without preparing an embedding index.

The approved private Unset wiki completed **12 nonempty pages** on 28 November 2026. It documents a filtered, immutable snapshot of commit
`f561ef3c740d24a423339a6d240d391ede24584f`: 552 files, 2,314,164 bytes, manifest
SHA-256 `3d704a112cb9bee22a046f1f91eba6f9d12f077da250d3838b5200a6454cfcb1`.
The selected source was explicitly authorized for OpenAI. Structure generation
received its inventory and root README; each page received its designated files
in full with numbered lines. This authoring path built no FAISS index and made
no Ollama embedding requests. Snapshot files were never executed.

Thirteen completed requests used 202,453 input and 20,582 output tokens, reserving
US$4.259840 within the separately approved US$10 allowance. The reservation is
not verified billing. No smoke request, paid retry or regeneration was made.
The saved pages contain 222–1,248 words each. An independent audit verified
490 source links, including 372 line citations, against the approved commit,
snapshot paths/hashes and valid line ranges. It found no missing-source requests
or generation-error placeholders. Targeted API, OpenFGA and Drizzle review found
no material contradiction; this is not an exhaustive factual or coverage review.
See the [private-run record](openai/private-run.md) for source selection, checks
and limitations.

External generation is disabled again. DeepWiki is healthy; the private cache
and ledger survived disablement, the historical public ledger remained unchanged,
and Ollama was not recreated. The verified nonempty private wiki is available at
<http://127.0.0.1:13010/unset-sh/unset-f561ef3c740d24a423339a6d240d391ede24584f-3d704a112cb9?type=local&language=en>.
**Local Ask/search for this snapshot remains unprepared and untested.** The wiki
initially selects its cached authoring provider; cloud Ask is denied. Manually
selecting Ollama and submitting a question may build a missing embedding index.
Opening a wiki with no valid cache automatically submits generation upstream;
verify the cached owner/repo/type/language before navigating to another identity.

## Historical public self-wiki

The approved public self-wiki finished on 28 November 2026 using the
[bounded OpenAI overlay](openai/README.md). External generation is now disabled
again. Six nonempty pages remain cached: five contain documentation, while
**Repository Intake, Indexing, and Model Configuration** requests source files
that were absent from its retrieved excerpts. Other pages also state source
coverage limits; completion does not establish complete documentation quality.
No automatic retry or regeneration was performed.

The smoke test, structure and six pages used eight completed requests, totalling
101,082 input and 7,661 output tokens. The ledger reserved US$2.621440 of the
US$5 allowance; this is a conservative reservation, not verified billing. The
cache and ledger survived the final DeepWiki-only recreation, and Ollama's
container was unchanged. The saved wiki is available through the private tunnel
at <http://127.0.0.1:13010/AsyncFuncAI/deepwiki-open>.

Models and repository/index volumes are preserved. The optional GPU override
remains inactive. Earlier local generation tests and thermal stops are recorded
below as historical evidence, not the current provider state.

**The reviewed DeepWiki-Open revision has no native MCP server.** Its HTTP and
WebSocket API is different from the official hosted DeepWiki MCP. The authored
[generation workflow](generation/README.md) connects agents through a separate private MCP controller
and isolated workers; the serving instance retains its disabled historical generation profile.

## Before starting

Confirm the approved host, free ports, fresh Compose project name and backup
location. Use Docker Engine and Compose 2.20+ on Linux amd64 or arm64. Reserve
4 CPU cores and up to 6 GiB RAM for this application's container, plus room for
the host, images, repository clones and indexes. Separately verify the existing
inference service's capacity and at least 10 GiB of model working space. The
optional dedicated fallback needs a 16 GiB host: its two limits total 14 GiB.
Upstream quotes 8 GB minimum for a combined setup. CPU generation can be slow.
The base Compose file attaches no GPU; the optional GPU override is explicit.

On a reviewed Docker 28+ target, only the `proxy` service binds loopback ports:
web 13010 and API 18001. DeepWiki itself publishes no ports. The deployed
no-publication override removes the proxy ports as well. Ollama has no published
port. The project network permits egress for public HTTPS Git clones and initial
model downloads. It is not an outbound allowlist. Model configuration contains
only Ollama in the base configuration; the deployed OpenAI overlay adds a fixed
cloud model whose calls are currently disabled. The dedicated fallback sets
`OLLAMA_NO_CLOUD=1`; verify that setting independently on the existing service
before sending source code.

Use an SSH tunnel from a trusted browser and machine, and point it at the proxy.
The proxy is Traefik (`traefik.yaml`), not code of ours. Both ports answer only
a loopback `Host`, so a rebound DNS name reaches nothing. The web port asks for
the operator's password with the browser's Basic sign-in and drops the image's
wildcard CORS header. The browser page opens its WebSockets directly on the API
port, so that port takes no password: Traefik routes only `/ws/chat`,
`/ws/codemap` and `/health` there, and only for requests whose `Origin` is
`http://127.0.0.1:13010`, with CORS for that origin alone. Every other DeepWiki
route (wiki cache and its delete, export, repository preparation, task
submission, local structure) is not routed on that port. Another web page cannot
set that `Origin`, so it cannot drive the API while a tunnel is open. A local
program on the client machine, or another user or container on the Docker host,
can set it, so the path list and a trusted machine are the limits, not `Origin`.
The `Origin` port must equal `DEEPWIKI_WEB_PORT`; Traefik's file cannot read the
environment, so `validate.py` fails when they differ.

Unverified: the path list comes from the pinned upstream source (`next.config.ts`
rewrites and `src/utils/websocketClient.ts` at `9c28366`), which sends the cache,
export, auth, language and local-structure calls through the web port, and uses
the API port for the two WebSockets. Other components that might call the API
port directly were not all read, and no test drives the real image through
Traefik, so a page feature may need another path added. Whether the upstream
routes behind the repository guard (`repo_policy.py` patches `Repo.__init__` and
`/local_repo/structure` only) all reach a clone through `Repo` is also unverified.
Both WebSocket upgrade requests through Traefik were not exercised here.
DeepWiki's own authorization code remains a UI gate and is not the access
control. Do not publish these ports, add a Pangolin route, or
treat the UI code as access control. Acceptance includes the historical
public/synthetic runs and the one explicitly approved filtered Unset snapshot.
Only that immutable snapshot is mounted read-only; no live checkout, Git
credentials, SSH agent, host home or Docker socket is supplied. The separately
approved OpenAI key remains a private read-only file, now mounted only on the
`openai-broker` sidecar. It is absent from the indexing container, from
container environment variables, and from browser input.

**Docker older than 28:** localhost publication has a documented same-L2 access
issue. The reviewed CT631 target uses Docker 26 and must include
`-f compose.no-publish.yaml` after `-f compose.yaml` in every Compose command.
That override publishes no ports and requires Compose 2.24.4+. Reach the proxy
container IP, not the DeepWiki container, through an authenticated SSH connection
to its Docker host. Forward local 13010 to proxy port 3000 and local 8001 to
proxy port 8001. Resolve the proxy IP again after recreation. Do not change host
firewall rules, upgrade Docker or publish ports to bypass this restriction.
The normal loopback commands below apply only to a reviewed Docker 28+ target.

## Operate the deployed homelab instance

The operator-owned `deployment.env` contains the project name, local Ollama
origin, unused base port defaults, and the path of the proxy's htpasswd file
(bcrypt, user `proxy`, owned by `65534:65534`, mode `0400`). It does not contain
the password. The current
`deployment.openai.private-f561ef3c740d.env` contains only reviewed key/ledger/snapshot
path references and `DEEPWIKI_OPENAI_ENABLED=no`. The historical public
`deployment.openai.env` is retained but is not selected. Commands
on `llm-01` use the
local Docker Unix socket and an empty Docker configuration directory:

```sh
cd /opt/unset-agent-services/deepwiki
env -u DOCKER_CONTEXT -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH \
  DOCKER_HOST=unix:///var/run/docker.sock DOCKER_CONFIG="$PWD/.docker-empty" \
  docker compose --project-name unset-deepwiki-homelab \
  --profile dedicated-ollama --env-file deployment.env \
  --env-file deployment.openai.private-f561ef3c740d.env \
  -f compose.yaml -f compose.no-publish.yaml -f compose.cpu-homelab.yaml \
  -f openai/compose.yaml -f openai/compose.private.yaml ps
```

Use the same five-file and two-env-file selection for this host's future
start/update commands, retaining external generation disabled. The earlier CPU
fallback used the first three files and ran `up -d --no-deps --wait ollama`, recreating
only Ollama and preserving both the model volume and DeepWiki repository/index
volume. Do not add the GPU override to routine starts or delete volumes to switch
modes.

`compose.cpu-homelab.yaml` is deliberately host-specific. The kernel identifies
E-cores16–23 and P-cores0–15; CT631 currently allows1-2,5,11,13,15,18,23.
CPU18/core34 and CPU23/core39 are its two available single-thread E-cores,
max3.6GHz rather than P-core4.9–5GHz. After the two-core guard stop, only the
cooler CPU18 was retained with quota1. Docker cpuset and actual process affinity
were verified as18. No host hardware policy changed.

`qwen3-unset-cpu:1.7b` is an optional local alias using `num_thread=1`. Its model,
template and license layer digests match the locked `qwen3:1.7b` exactly; the
original tag remains unchanged. Its derived manifest and source digest are in
`models.lock.json`, and its recipe is `models/qwen3-unset-cpu.Modelfile`. The
creation used the official [create API](https://docs.ollama.com/api/create),
which applies model parameters without downloading new weights when the base
is installed. The active model store uses the pinned version's
[`manifests-v2` resolver](https://github.com/ollama/ollama/blob/v0.40.16/manifest/paths.go);
the legacy manifest directory is not authoritative. No alias generation test
ran before the external-provider setup. DeepWiki's default local catalog
still selects the original `qwen3:1.7b`; an idle healthy daemon does not establish
that full local wiki generation is sustainable. The checker verifies the alias
digest if installed and never creates it implicitly.

The approved provider setup and final disable step recreated only DeepWiki.
Its mounted checker and model-lock hashes now match the canonical host files.
The base models and optional alias remain in the model volume; no new alias
inference or local Ask request was run during the external-provider acceptance.

Recheck `/sys/fs/cgroup/cpuset.cpus.effective` and
`/sys/devices/cpu_atom/cpus` on this host after a CT/host restart or CPU change.
If18 is unavailable, stop and review a replacement instead of broadening
silently. Do not use this override unchanged on another machine. The supported
[Compose cpuset field](https://docs.docker.com/reference/compose-file/container-spec/#cpuset)
restricts CPU IDs independently of a runtime's thread autodetection.

The reviewed NVIDIA device is an RTX A4500 Laptop GPU with 16 GiB VRAM,
compute capability 8.6 and driver 615.71.09. The host already supplies the NVIDIA
container runtime. The inactive override uses `deploy.resources.reservations.devices`,
compatible with the host's Compose 2.26.1; it does not require the newer `gpus`
property. Concurrency and loaded-model limits remain one. Check ownership and
temperature before attaching a different GPU. The initial acceptance task used
a conservative 75°C cutoff. During comprehensive self-wiki
generation the GPU reached 84°C and reported hardware/software thermal slowdown.
Only this project's Ollama container was stopped, and GPU temperature fell to
69–70°C. The GPU reported target 87°C, slowdown 95°C and shutdown 98°C; those
reported limits did not override the task cutoff. CPU-only inference was then
selected. No persistent thermal controller, power limit or host driver change
was installed.

A short CPU-only generation completed at GPU 60–62°C / CPU package 56–64°C.
The subsequent concise self-wiki retry sustained roughly two CPU cores and
4.98 GiB RAM, then CPU package temperature reached 82°C at 23:57:42 UTC while
the GPU was 62°C. The bounded monitor stopped only Ollama at the agreed 75°C
cutoff. CPU package temperature then fell to 53–58°C. Its reported maximum and
critical values are 100°C. No chat completion occurred before that stop.

The subsequent read-only assessment identified an Intel i9-12950HX with
[Intel-rated Tjunction and maximum operating temperature of 100°C](https://www.intel.com/content/www/us/en/products/sku/228439/intel-core-i912950hx-processor-30m-cache-up-to-5-00-ghz/specifications.html).
An 82°C CPU sample alone is below that limit and does not demonstrate overheating
or damage. CPU throttle counters were not sampled before that run, so active
CPU throttling at 82°C was not established. The cooled baseline had zero counter
delta, critical alarm 0, working fans and light host load.

The reviewed E-core retry used a 90°C CPU/package cutoff (10°C below the rated
maximum), or increases in the **selected E-cores' core thermal-throttle counters
in two consecutive 10-second samples**. It saves complete before/after counter
vectors. A lone host-wide package-counter event is informational, because it
cannot establish attribution to this container. GPU thermal flags are also observed while its
device attachment remains disabled. This guard is a task-scoped monitor, not a
persistent thermal service or hardware-policy change. A long job requires
continued monitoring; startup health or the short acceptance test does not
prove sustained-load behaviour. The E-core retry reached a sampled CPU package
and Core39 temperature of 91°C at 00:21:04 UTC on 28 November, so the monitor
stopped only Ollama. Core34 was 84°C; GPU was 69°C, idle, with no thermal flags.
The stop interval had zero counter increments; the temperature condition fired.
Ollama exited cleanly, while DeepWiki remained healthy. CPU package cooled to
64°C, 58°C and 56°C. The job had not completed its wiki structure. Full counter
vectors and cooldown evidence remain on the host as `ecore-monitor.json` and
`ecore-cooldown.json`. This establishes that the chosen task guard was reached,
not hardware damage. No automatic restart is configured by this monitor.

Runner metadata showed a 23,427-token structure prompt with context32,000,
batch1,024 and automatic16-thread selection despite the two-CPU affinity.
No prompt text was copied into these records. The input context, model and
thread parameters were not changed during that run.

An earlier broader-counter retry at 00:05:13 UTC,
a CPU thermal-throttle counter increased by one from its baseline, so the monitor
stopped only Ollama. The interval included a CPU package sample of 86°C; the
sample at the stop was 59°C, so temperature peaks can fall between observations.
These counters are host-wide and cannot uniquely attribute the event to this
container. The GPU remained unattached and its thermal flags were inactive.
An embedding request completed, but the task still had no wiki structure or
pages when the guard fired. This is a recorded throttle event, not a claim of
hardware damage.

The local Ollama configuration retains its 32000-token context setting to avoid silently
truncating repository context. The pinned Ollama streamer already appends
`/no_think` but only forwards temperature, top_p and num_ctx. Adding num_predict
to generator.json would be ignored by that source; a bounded production output
budget for Ollama needs a separately reviewed application change. The bounded
OpenAI overlay has its own enforced input/output and spending limits.

The client SSH tunnel binds only `127.0.0.1:13010` and `127.0.0.1:8001`, and
those forwards must target the proxy container. The historical private address
`172.19.0.3` was the DeepWiki container before the proxy existed; resolve the
proxy address again after recreating the project. With those local ports free,
open a tunnel:

```sh
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -i ~/.ssh/id_ed25519 \
  -M -S /tmp/unset-tool-setup-20261127/deepwiki-ssh.sock -fN \
  -L 127.0.0.1:13010:<proxy-container-ip>:3000 -L 127.0.0.1:8001:<proxy-container-ip>:8001 \
  root@10.10.0.81
```

Open <http://127.0.0.1:13010> and sign in as `proxy` with the operator password. Close
the tunnel when it is idle, including as soon as the browser session is finished.
Closing it is a host action. This repository does not start, keep, or stop the
SSH client:

```sh
ssh -S /tmp/unset-tool-setup-20261127/deepwiki-ssh.sock -O exit root@10.10.0.81
```

The tunnel ends if its SSH connection fails or the client restarts; it is not a
public route or a system service. The host's forward filtering and independent
LAN connection checks confirmed the unpublished application ports are inaccessible
from the LAN. Recheck that boundary after host network/firewall changes.

## Use the approved existing local Ollama service

Work from this directory on the approved host. Copy `settings.env.example` to
an operator-owned file outside the checkout. Choose a fresh project name and
unused loopback ports. Do not reuse another installation's named volumes. Set
`DEEPWIKI_OLLAMA_URL` only after inspecting the approved existing Ollama service,
its listener and the route from this application's container. Restrict any
listener/firewall change to the approved client; do not expose Ollama publicly.

This validation needs no daemon or credentials:

```sh
python3 validate.py
```

The existing inference service's owner controls startup, cloud mode, access,
capacity and retention. This Compose file cannot enforce them remotely. No
endpoint authentication credential is wired here. With that service ready,
check its model digests without changing it:

```sh
docker compose --env-file /absolute/path/deepwiki-settings.env -f compose.yaml run --rm --no-deps --entrypoint python deepwiki /opt/deepwiki-check-models.py
```

If models are missing or differ, the user-authorized provisioning command below
downloads the two required models. Replace the example origin with the exact
approved origin also present in the settings file. It may update these two model
tags; it never deletes or prunes other models. An origin mismatch or changed
upstream model manifest fails closed:

```sh
docker compose --env-file /absolute/path/deepwiki-settings.env -f compose.yaml run --rm --no-deps --entrypoint python deepwiki /opt/deepwiki-check-models.py --pull --approved-existing-origin http://approved-local-ollama-host:11434
```

Start the proxy after model verification succeeds. Compose starts DeepWiki first
because the proxy waits for it to be healthy:

```sh
docker compose --env-file /absolute/path/deepwiki-settings.env -f compose.yaml up -d --wait --wait-timeout 300 proxy
```

The published startup script warns about missing OpenAI/Google keys. They are
unnecessary for this Ollama configuration; do not add keys to silence it. The
image retains its upstream container UID 0 and `/root/.adalflow` state path.
All capabilities are dropped, new privileges are forbidden and the root
filesystem is read-only. Only project volumes and bounded temporary filesystems
are writable. Startup on CT631 verified these write-path constraints.

## Connect and verify

From the client, substitute the approved SSH host:

```sh
ssh -N -L 13010:127.0.0.1:13010 -L 8001:127.0.0.1:18001 <approved-ssh-host>
```

On this Docker 28 path the host addresses are the proxy. Open `http://127.0.0.1:13010` and sign in. Close the SSH tunnel when it is idle; that command runs on the host, not in this repository. Keep the **client-side API tunnel on port 8001**:
the published frontend derives its API/WebSocket address from the browser's
hostname and that build-time default. A runtime variable cannot rebuild the
browser code. If host ports differ, change the right-hand tunnel targets while
retaining local API port 8001.

A request without the page's `Origin`, or for a path other than the three above,
is refused before it reaches DeepWiki.
This check does not use the password:

```sh
curl --silent --output /dev/null --write-out '%{http_code}\n' http://127.0.0.1:8001/health
curl --silent --output /dev/null --write-out '%{http_code}\n' http://127.0.0.1:13010/
```

The responses are `404` (API, no `Origin`) and `401` (web, no password). Do not
put the password in a shell command or a log.

The base catalogue contains only `ollama`, defaulting to `qwen3:1.7b`. The deployed
overlay also lists `openai` / `gpt-6.2-sol`, although external generation is now
disabled. A cached wiki initially selects its authoring provider in Ask; cloud
Ask is denied. Local Ask for the private snapshot has no prepared or verified
index, and selecting Ollama then submitting a question can start indexing.
Model metadata and process health do not prove retrieval readiness or answer
quality. No new local Ask inference or visual browser/WebSocket acceptance was
performed. Any later generation or indexing test needs its own approved scope;
the completed runs are not automatic retry allowances. Never include private messages, secrets
or user data in an acceptance test.

## Optional dedicated CPU-only fallback

If an independent inference service is explicitly chosen later, set
`DEEPWIKI_OLLAMA_URL=http://ollama:11434` and use the optional profile. It has no
published port or GPU device, disables cloud mode and owns a separate volume:

```sh
docker compose --profile dedicated-ollama --env-file /absolute/path/deepwiki-settings.env -f compose.yaml up -d --wait ollama
docker compose --env-file /absolute/path/deepwiki-settings.env -f compose.yaml run --rm --no-deps --entrypoint python deepwiki /opt/deepwiki-check-models.py --pull
```

Then start `proxy` with the earlier command. No existing inference service
needs to be stopped or have its models removed to use this fallback.

## Data, credentials and execution boundary

`deepwiki-data` holds clones, generated pages and serialized indexes;
`ollama-data` holds model weights and Ollama's runtime state. Back up derived
source data and cached documentation as sensitive: the approved private snapshot
and generated wiki now contain private repository material. Do not import
untrusted cache volumes: upstream loads serialized LocalDB state. Never delete
volumes to recover a failed start; keep rollback/restore copies separate.

Upstream supports private GitHub/GitLab/Bitbucket tokens, but embeds them in
clone URLs. They can enter Git process arguments and persist in clone metadata;
masking some errors does not remove that exposure. **Do not supply private tokens
to this deployment; upstream still accepts them.** The approved private run
uses a filtered Git snapshot transferred over SSH, not a credentialed clone.
Its root-owned private parent, read-only files, strict manifest and dedicated
ledger bind the run to one source revision. Broader private access still needs
review of credentials, cache ownership, API authorization and logs. Repository
intake accepts `https://github.com/<owner>/<repo>` only. The one exception is
the exact `DEEPWIKI_PRIVATE_SOURCE_ROOT` from the reviewed private snapshot, so
that cached local wiki keeps its source identity. Every other local path is
rejected. A GitHub-only rule with no snapshot exception would hide that wiki,
so the snapshot root stays allowed and nothing else on the filesystem does.

The inspected indexing path clones and reads files, embeds text and calls a
model; it does not deliberately install repository dependencies or run builds.
This does not establish protection against parser flaws, malicious Git input or
prompt injection. Generated documentation is untrusted output, not commands or
permission to operate the homelab. Logs can contain repository URLs, file paths,
prompt topics and exception details. Keep them local and bounded; do not export
them into chats or enable debug logging for sensitive content.

## Initial local acceptance (historical)

The initial acceptance verified both pinned containers healthy with read-only
root filesystems and both model manifest digests matching the lock. Synthetic
embedding returned 768 finite values; Qwen returned the expected short answer with thinking disabled and a 32-token
budget. CUDA logs confirmed all 29 model layers on GPU. The approved public
`modelcontextprotocol/quickstart-resources` repository was cloned and its
`weather-server-python` subtree indexed in 26 seconds; repository code was not
executed. Temperature peaked at 67°C during synthetic inference and 70°C during
indexing, below the 75°C test stop threshold.

Those initial checks did not establish full wiki generation, answer quality or
browser WebSocket interaction. The later bounded public OpenAI run established a
six-page cache with the content limitations stated above; its post-run web, wiki
and API routes returned HTTP200 after disabling external generation. The private
run subsequently produced 12 cached pages using designated source files. These
runs do not establish backup recovery, local private Ask readiness or unattended
thermal behaviour. The initial CPU test passed
embedding but failed an exact-word generation assertion with a shorter token
budget and default thinking; no CPU generation quality claim is made.

## Pins, licences and verification limits

[sources.json](sources.json) records source and registry evidence. DeepWiki's
November 15 source commit and image revision match. Ollama 0.40.16 has November 9
image builds. The separately checked Ollama 0.40.17 image was rebuilt November 21
and is not the deployed pin. Source dates and selected digests remain recorded
in the manifest.

`models.lock.json` records full model manifest digests checked before and after
provisioning. The reviewed Qwen download is about 1.36 GB, and Nomic about 274 MB;
10 GiB allows working space and growth. The publisher catalogue lists both as
more than a year old. Mutable tags are not accepted as implicit upgrades.

DeepWiki and Ollama are MIT licensed. Both selected model licence layers contain
Apache-2.0 text; all four licences are preserved beside this file. Image packages
retain their own licences. Image signatures, vulnerability scans and backup restore remain unverified.
See [validation.json](validation.json) for actual runtime acceptance results;
an HTTP route check does not establish browser interaction or full wiki quality. Review source, image
and model pins together when upgrading; do not substitute `latest` or rebuild
against floating base images implicitly.

Primary sources: [DeepWiki Ollama guide](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/Ollama-instruction.md),
[configuration](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/config.py),
[repository cloning](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/repository.py),
[API and CORS](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/main.py),
[browser connections](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/src/utils/websocketClient.ts),
[Ollama Docker](https://docs.ollama.com/docker),
[Compose GPU reservations](https://docs.docker.com/compose/how-tos/gpu-support/),
[Ollama GPU requirements](https://docs.ollama.com/gpu),
[Ollama cloud mode](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features),
[Qwen](https://ollama.com/library/qwen3:1.7b), and
[Nomic](https://ollama.com/library/nomic-embed-text:v1.5).

## Agent access and generator runs

The documentation engineer follows this section before using the instance or running the generator.

DeepWiki is local only: use the self-hosted instance and nothing else. The hosted DeepWiki MCP (`deepwiki` in the docs profile) and deepwiki.com are not allowed, because they send repository names and questions to an outside service. DeepWiki output is evidence to verify against source, never the documentation itself. The instance also runs a small local model (Ollama) that answers questions about a wiki through its Ask feature; use it to find where to look, and treat its answers as leads from a small model that can be wrong or incomplete, not as facts.

The self-hosted instance (`.agents/tools/deepwiki/service/`) is reachable only through the operator's SSH tunnel on `127.0.0.1`: web `http://127.0.0.1:13010` behind Traefik basic auth (user `proxy`), API `http://127.0.0.1:8001`, which answers only requests with `Origin: http://127.0.0.1:13010`. Read the password only from the environment variable `DEEPWIKI_PROXY_PASSWORD`, which Alex provides in the session. Pass it without putting it on a command line: `printf 'user = "proxy:%s"\n' "$DEEPWIKI_PROXY_PASSWORD" | curl -sS -K - http://127.0.0.1:13010/...`. If the variable or the tunnel is missing, report that and stop; never search for, read or copy the proxy's credential or users file, and never print, log or commit the password. This path does not go through `run.py`, and its `localhost` URLs would pass the launcher's URL rule anyway.

The documentation engineer owns what the generator reads and produces: `.agents/tools/deepwiki/service/config/` (`generator.json`, `embedder.json`), `sources.json`, the snapshot selection and exclusions, `validate.py` and the run records in `.agents/tools/deepwiki/service/README.md` and `openai/`. The platform engineer owns the containers, compose files, models, networking and host.

1. Treat the wiki as generated evidence, not documentation: every page that is promoted into `docs/` is rewritten and verified by you against the source.
2. Before any run, name the commit, the snapshot manifest and exclusions, and check that no secret, credential, private message or personal data is in the selected files. External generation stays disabled. Enabling it, sending source to a provider and spending budget each need Alex's explicit approval for that run and its allowance; an earlier approval does not carry over.
3. After a run, audit it: pages non-empty, no generation-error placeholders, source links and line citations resolve against the approved commit, and no page contradicts the code. Record the result and its limits in the run record; say what was not checked.
4. A wiki that opens with no valid cache starts generation upstream. Never navigate to an uncached identity with external generation enabled.
5. Reading cached wiki pages and asking questions through the tunnel need no approval beyond the password already provided. Ask uses the local Ollama provider only: never select a cloud or OpenAI provider (cloud Ask is denied). The first question on a snapshot may build a local embedding index, which is slow on the CPU-only host; the README records local Ask for the current snapshot as unprepared and untested, so say when you trigger that and report what happened. Starting a generation, changing the generator configuration on the host, or opening the API with another `Origin` does.
