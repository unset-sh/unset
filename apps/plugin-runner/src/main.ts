// Separate process: runs plugin calls for the API, each in its own workerd isolate (workerd.ts), one workerd process per
// plugin, and makes each plugin's Core calls over HTTPS with its run's token (core.ts). It holds no secret, database
// role or session, and needs none: CORE_CA_FILE is Core's public CA certificate.
import { bootOrExit } from "@unset-sh/server-kit";
import { configSchema } from "./config.ts";
import { createCoreClient } from "./core.ts";
import { runnerServer } from "./server.ts";
import { createWorkerdRunner } from "./workerd.ts";

const config = bootOrExit(configSchema);
const { CORE_URL: url, CORE_CA_FILE: caFile } = config;
const core = createCoreClient({ url, ...(caFile === undefined ? {} : { ca: await Bun.file(caFile).text() }) });
// For a developer's own machine only: plugin errors and console output on standard error.
const debug = config.PLUGIN_RUNNER_DEBUG === "1";
Bun.serve({ port: config.LISTEN_PORT, ...runnerServer(await createWorkerdRunner({ debug }), core) });
