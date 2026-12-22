# Plugin runner

Apply the [root instructions](../../AGENTS.md). This app runs each plugin backend call the API asks for in a
workerd process of its own (`src/workerd.ts`). The API sends each run's bundled module, read from
the package store by hash; the runner reads no package and holds no socket to a container engine (apps/api
domains/plugins and libs/plugin-sandbox own every decision about who may run what).

## Local rules

- It holds no secret, database role or session, and must not gain one. Its only caller is the API, on a network shared
  with nobody else.
- Every run has its own process, private folder and callback socket, holding one new unnamed isolate with no bindings and
  `globalOutbound: null`. It reaches Core only through its RpcTarget, and the runner passes those calls on over the
  WebSocket the API opened for that run. The runner itself connects to nothing.
- However a run ends, its process is dead and its folder gone before the runner answers and frees the slot. Open-source
  workerd has no per-isolate CPU or memory limit and does not claim to be a hardened sandbox, so the process, and the
  container around it, is the unit of containment ([isolation](docs/isolation.md)). Loosening any of these, or raising
  `MAX_RUNS` or `MAX_PER_PLUGIN`, is a security change: ask first.
- The host worker's call back to the runner refuses a redirect (`redirect: "error"`, which needs the
  `fetch_redirect_error` flag), so an answer can never send a run's call somewhere else.
- `protocol-version` numbers what the API and the runner say to each other. Raise it in the change that makes the API
  need a newer runner: a staging deploy refuses a pinned runner whose number is below the API's commit's.
- It never reads what a plugin says about who it acts for: only the operation and its input pass to the API.

## Completion checks

Run `bun run check` here. After a change, build the image from the repository root
(`docker build -f apps/plugin-runner/Dockerfile .`).
