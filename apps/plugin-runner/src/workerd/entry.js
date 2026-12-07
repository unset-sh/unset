// Spike (claude/workerd-spike). The plugin isolate's main module, the workerd counterpart of
// packages/plugin-sdk/run.js: it calls the backend's default export `(input, core)` once per run. The plugin can
// rewrite all of this; the host trusts none of it (host.js).
import { WorkerEntrypoint } from "cloudflare:workers";
import backend from "../plugin/backend.js";

export default class extends WorkerEntrypoint {
  async run(input, core) {
    return await backend(input, { call: (operation, callInput) => core.call(operation, callInput) });
  }
}
