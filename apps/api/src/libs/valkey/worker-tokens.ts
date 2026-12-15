// The plugin worker's spent envelope jtis and live session token hashes (domains/plugins/worker-session.ts
// `WorkerTokenStore`) in the queue Valkey. Each key expires by itself, so nothing sweeps. Only token hashes name keys.
import type { WorkerTokenStore } from "../../domains/plugins/worker-session.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

export function createWorkerTokenStore(options: ValkeyOptions): WorkerTokenStore {
  const client = clientOf(options);
  return {
    async burn(jti, ttlMs) {
      return (await client.send("SET", [`plugin-worker-jti:${jti}`, "1", "NX", "PX", String(ttlMs)])) === "OK";
    },
    async put(hash, scope, ttlMs) {
      await client.send("SET", [`plugin-worker-token:${hash}`, scope, "PX", String(ttlMs)]);
    },
    async scopeOf(hash) {
      const scope: unknown = await client.send("GET", [`plugin-worker-token:${hash}`]);
      return typeof scope === "string" ? scope : null;
    },
  };
}
