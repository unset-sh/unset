// The trusted worker in each plugin's workerd process (workerd.ts writes its config).
// For each run it loads the plugin's backend into a new, unnamed isolate through the Worker Loader, with no bindings
// and no network (globalOutbound: null), and calls the plugin entry's run(input, core) over RPC. `core` is an
// RpcTarget scoped to this run: it is the plugin's only way out, and it carries only the operation and its input to
// the runner, which owns the run id. Worker Loader: workerd.capnp `workerLoader` (needs `--experimental`, workerd
// 1.20261202.1); RpcTarget and WorkerEntrypoint: `cloudflare:workers`.
import { RpcTarget } from "cloudflare:workers";

const COMPATIBILITY_DATE = "2026-11-01";

class Core extends RpcTarget {
  #runner;
  #run;

  constructor(runner, run) {
    super();
    this.#runner = runner;
    this.#run = run;
  }

  async call(operation, input) {
    const answer = await this.#runner.fetch("http://runner/call", {
      method: "POST",
      headers: { "content-type": "application/json", "x-run": this.#run },
      body: JSON.stringify({ operation, input }),
    });
    return answer.json();
  }
}

export default {
  async fetch(request, env) {
    // The runner's readiness check.
    if (request.method !== "POST") return new Response(null, { status: 204 });
    const { run, entry, backend, input } = await request.json();
    // Unnamed: a fresh isolate for every run, dropped when the run ends, so nothing a run keeps in module state
    // reaches the next run or another member, as with a container per run.
    const worker = env.LOADER.load({
      compatibilityDate: COMPATIBILITY_DATE,
      mainModule: "core/entry.js",
      modules: { "core/entry.js": entry, "plugin/backend.js": backend },
      globalOutbound: null,
      env: {},
    });
    try {
      const value = await worker.getEntrypoint().run(input, new Core(env.RUNNER, run));
      return Response.json({ type: "done", value });
    } catch (error) {
      // Only a developer's runner (DEBUG) is told why: the error may carry what the plugin read about a member.
      return Response.json(env.DEBUG ? { type: "failed", detail: String(error?.stack ?? error) } : { type: "failed" });
    }
  },
};
