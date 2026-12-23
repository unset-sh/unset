// Test support for the OpenFGA adapter: a real server (FGA_URL, FGA_KEY; locally `docker compose up -d openfga` at the
// repository root), never a fake. Each test file gets its own store, with packages/authz's model written to it by the
// package's own write-model step.
import { join } from "node:path";
import { Secret } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import { createOpenFgaAuthz } from "./index.ts";

const WRITE_MODEL = join(import.meta.dirname, "../../../../../packages/authz/src/openfga/write-model.ts");

/**
 * Access decided by a store of this file's own, and `down`, the same store behind an address nothing answers on. The
 * test hands in its `fetch`: outside tests only the egress guard uses the global one (libs/egress/egress-home.test.ts).
 */
export async function startTestOpenFga(send: typeof fetch): Promise<{
  readonly access: ReturnType<typeof createOpenFgaAuthz>;
  readonly down: ReturnType<typeof createOpenFgaAuthz>;
  /** What a process of its own is configured with to ask the same store. */
  readonly store: { readonly url: string; readonly storeId: string; readonly modelId: string; readonly key: string };
}> {
  const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
  const key = process.env.FGA_KEY ?? "local-only-openfga-key";
  const created = await send(`${url}/stores`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ name: `test-${crypto.randomUUID()}` }),
  });
  if (!created.ok) throw new Error(`OpenFGA made no store: ${created.status}`);
  const { id: storeId } = (await created.json()) as { id: string };
  const written = Bun.spawnSync(["bun", WRITE_MODEL], {
    env: { PATH: process.env.PATH ?? "", FGA_URL: url, FGA_STORE_ID: storeId, FGA_KEY: key },
  });
  if (written.exitCode !== 0) throw new Error(`write-model failed: ${written.stderr.toString()}`);
  const modelId = written.stdout.toString().trim();
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  const on = (server: string) =>
    createOpenFgaAuthz({ url: server, storeId, modelId, key: new Secret(key), timeoutMs: 2_000, log });
  return { access: on(url), down: on("http://127.0.0.1:9"), store: { url, storeId, modelId, key } };
}
