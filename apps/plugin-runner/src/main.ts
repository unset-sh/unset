// Separate process: runs plugin calls for the API, each in its own workerd isolate (workerd.ts), one workerd process per
// plugin, and makes each plugin's Core calls over HTTPS with its run's token (core.ts). It holds no secret, database
// role or session, and needs none: CORE_CA_FILE is Core's public CA certificate.
import { createCoreClient } from "./core.ts";
import { runnerServer } from "./server.ts";
import { createWorkerdRunner } from "./workerd.ts";

const port = Number(process.env.LISTEN_PORT ?? "8080");
const url = process.env.CORE_URL;
if (url === undefined) throw new Error("CORE_URL names Core's plugin-call listener");
const caFile = process.env.CORE_CA_FILE;
const core = createCoreClient({ url, ...(caFile === undefined ? {} : { ca: await Bun.file(caFile).text() }) });
// For a developer's own machine only: plugin errors and console output on standard error.
const debug = process.env.PLUGIN_RUNNER_DEBUG === "1";
Bun.serve({ port, ...runnerServer(await createWorkerdRunner({ debug }), core) });
