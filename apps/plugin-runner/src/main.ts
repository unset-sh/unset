// Separate process: runs plugin calls for the API, each in its own workerd isolate (workerd.ts), one workerd process per
// plugin. It holds no secret, database role or session, and needs none.
import { runnerServer } from "./server.ts";
import { createWorkerdRunner } from "./workerd.ts";

const port = Number(process.env.LISTEN_PORT ?? "8080");
Bun.serve({ port, ...runnerServer(await createWorkerdRunner()) });
