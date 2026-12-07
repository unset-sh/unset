// Separate process, the only one that holds the Docker socket: runs plugin calls for the API, each in its own
// container (docker.ts), or with PLUGIN_ISOLATION=workerd in its own workerd isolate (workerd.ts). It holds no secret,
// database role or session, and needs none.
import { runnerServer } from "./server.ts";
import { createWorkerdRunner } from "./workerd.ts";

const port = Number(process.env.LISTEN_PORT ?? "8080");
const socket = process.env.DOCKER_SOCKET ?? "/var/run/docker.sock";
const runtime = process.env.PLUGIN_RUNTIME;
const isolation = process.env.PLUGIN_ISOLATION ?? "docker";
if (isolation !== "docker" && isolation !== "workerd") throw new Error("PLUGIN_ISOLATION is docker or workerd");
const isolates = isolation === "workerd" ? await createWorkerdRunner() : undefined;
Bun.serve({ port, ...runnerServer({ socket, ...(runtime ? { runtime } : {}) }, isolates) });
