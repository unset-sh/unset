# Plugin runner

Apply the [root instructions](../../AGENTS.md). This app runs each plugin backend call the API asks for in its own
workerd isolate (`src/workerd.ts`), one workerd process per plugin (until N06, then one per run). The API sends each run's bundled module, read from
the package store by hash; the runner reads no package and holds no socket to a container engine (apps/api
domains/plugins and libs/plugin-sandbox own every decision about who may run what).

## Local rules

- It holds no secret, database role or session, and must not gain one. Its only caller is the API, on a network shared
  with nobody else.
- Every run keeps a new unnamed isolate with no bindings and `globalOutbound: null`, reaches Core only through its run's
  RpcTarget (which the runner relays to Core over HTTPS with the run's token until N06, trusting only `CORE_CA_FILE`), and kills its plugin's process at its deadline or on cancel: open-source workerd has no per-isolate CPU or
  memory limit, so the process (and the container or pod around it) is the unit of containment
  ([isolation](docs/isolation.md)). Loosening any of these is a security change: ask first.
- The host worker's call back to the runner refuses a redirect (`redirect: "error"`, which needs the
  `fetch_redirect_error` flag), so an answer can never send a run's call somewhere else.
- It never reads what a plugin says about who it acts for: only the operation and its input pass to the API.

## Completion checks

Run `bun run check` here. After a change, build the image from the repository root
(`docker build -f apps/plugin-runner/Dockerfile .`).
