# Plugin runner

Apply the [root instructions](../../AGENTS.md). This app runs each plugin backend call the API asks for in its own
container, through the Docker Engine API on a unix socket, or with `PLUGIN_ISOLATION=workerd` in its own workerd
isolate (`src/workerd.ts`), one workerd process per plugin. It is the only service that holds that socket, which is root
on its host; the API never does (apps/api domains/plugins and adapters/plugin-runner own every decision about who may
run what).

## Local rules

- It holds no secret, database role or session, and must not gain one. Its only caller is the API, on a network shared
  with nobody else.
- Every plugin container keeps no network, a read-only root, no capabilities, `no-new-privileges`, an unprivileged
  user, the memory, CPU and process limits, the deadline, and removal when it stops (`src/docker.ts`). Loosening any of
  them is a security change: ask first. `PLUGIN_RUNTIME=runsc` runs plugins under gVisor where it is installed.
- Every workerd run keeps a new unnamed isolate with no bindings and `globalOutbound: null`, reaches Core only through
  its run's RpcTarget, and kills its plugin's process at its deadline or on cancel: open-source workerd has no
  per-isolate CPU or memory limit, so the process (and the container or pod around it) is the unit of containment.
- It runs only images named by digest and never pulls; the environment provides each image.
- It never reads what a plugin says about who it acts for: only the operation and its input pass to the API.

## Completion checks

Run `bun run check` here with Docker reachable (`DOCKER_SOCKET`, default `/var/run/docker.sock`); the sandbox tests
fail, never skip, without it. After a change, build the image from the repository root
(`docker build -f apps/plugin-runner/Dockerfile .`).
