// The trusted worker in each plugin's workerd process (workerd.ts writes its config). For each run it loads the
// backend into a new, unnamed isolate through the Worker Loader with no bindings and no network, and calls the plugin
// entry's run(input, core) over RPC; `core` is scoped to the run and carries only the operation and its input.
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
      redirect: "error",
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
