// The trusted worker in each run's workerd process (workerd.ts writes its config). It loads the backend into a new,
// unnamed isolate through the Worker Loader with no bindings and no network, and calls the plugin entry's
// run(input, core) over RPC; `core` carries only the operation and its input, to the run's own callback socket.
import { RpcTarget } from "cloudflare:workers";

const COMPATIBILITY_DATE = "2026-11-01";

class Core extends RpcTarget {
  #runner;

  constructor(runner) {
    super();
    this.#runner = runner;
  }

  async call(operation, input) {
    const answer = await this.#runner.fetch("http://runner/call", {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation, input }),
    });
    return answer.json();
  }
}

export default {
  async fetch(request, env) {
    // The runner's readiness check.
    if (request.method !== "POST") return new Response(null, { status: 204 });
    const { entry, backend, input } = await request.json();
    // Unnamed, so workerd never keeps the isolate for a later request. The process serves this one run.
    const worker = env.LOADER.load({
      compatibilityDate: COMPATIBILITY_DATE,
      mainModule: "core/entry.js",
      modules: { "core/entry.js": entry, "plugin/backend.js": backend },
      globalOutbound: null,
      env: {},
    });
    try {
      const value = await worker.getEntrypoint().run(input, new Core(env.RUNNER));
      return Response.json({ type: "done", value });
    } catch (error) {
      // Only a developer's runner (DEBUG) is told why: the error may carry what the plugin read about a member.
      return Response.json(env.DEBUG ? { type: "failed", detail: String(error?.stack ?? error) } : { type: "failed" });
    }
  },
};
