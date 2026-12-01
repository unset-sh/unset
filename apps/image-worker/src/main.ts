// The image worker process. It holds no secret, no database role, no store key and no session, and speaks only to the
// API on their own internal network (deploy/services/image-worker/compose.yaml). PORT defaults to 8090.
import { createWorker } from "./worker.ts";

const port = Number(process.env.PORT ?? "8090");
Bun.serve({ port, ...createWorker() });
