// The plugin isolate's main module: it calls the backend's default export `(input, core)` once per run
// (packages/plugin-sdk). The plugin can rewrite all of this; the host trusts none of it (host.js).
import { WorkerEntrypoint } from "cloudflare:workers";
import backend from "../plugin/backend.js";

export default class extends WorkerEntrypoint {
  async run(input, core) {
    return await backend(input, { call: (operation, callInput) => core.call(operation, callInput) });
  }
}
