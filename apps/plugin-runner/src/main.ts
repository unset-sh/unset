// Separate process, the only one that holds the Docker socket: runs plugin calls in their own containers
// (docker.ts) for the API. It holds no secret, database role or session, and needs none.
import { runnerServer } from "./server.ts";

const port = Number(process.env.LISTEN_PORT ?? "8080");
const socket = process.env.DOCKER_SOCKET ?? "/var/run/docker.sock";
const runtime = process.env.PLUGIN_RUNTIME;
Bun.serve({ port, ...runnerServer({ socket, ...(runtime ? { runtime } : {}) }) });
