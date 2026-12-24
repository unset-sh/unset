// Separate process: runs plugin calls for the API, each in a workerd process of its own (workerd.ts). A plugin's calls to
// Core go back on the WebSocket the API opened for the run (server.ts), so the runner connects to nothing. It holds no
// secret, database role or session, and needs none.
import { bootOrExit, defineLogger, NO_BODY_BYTES, onProcessEvents } from "@unset-sh/server-kit";
import { configSchema } from "./config.ts";
import { FINISH_MS, runnerServer, STOP_WITHIN_MS } from "./server.ts";
import { createWorkerdRunner } from "./workerd.ts";

const config = bootOrExit(configSchema);
// For a developer's own machine only: plugin errors and console output on standard error.
const debug = config.PLUGIN_RUNNER_DEBUG === "1";
const log = defineLogger(["run.done"], (error) => (error instanceof Error ? error.name : "unknown"))({
  service: "plugin-runner",
  commit: config.UNSET_COMMIT,
  env: config.UNSET_ENV,
});
const report = (fields: Parameters<typeof log.info>[1]) => log.info("run.done", fields);
const runner = await createWorkerdRunner({ debug });
// A run arrives on the WebSocket, which has a cap of its own (server.ts maxPayloadLength).
const server = Bun.serve({
  port: config.LISTEN_PORT,
  maxRequestBodySize: NO_BODY_BYTES,
  ...runnerServer(runner, report),
});
// A run cut off half-way fails for its member, or runs a second time for an event. A new one is refused meanwhile.
onProcessEvents(
  log,
  async () => {
    await Promise.race([runner.finish(), Bun.sleep(FINISH_MS)]);
    // Its workerd children outlive it unless closed here.
    await runner.close();
    // Not at once: an outcome may still be on its way.
    await server.stop();
  },
  { graceMs: STOP_WITHIN_MS },
);
