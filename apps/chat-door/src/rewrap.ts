// `bun run seal:rewrap`: moves the door's sealed columns, each browser's lock key and each member's passkey salt, onto
// the door keyring's active key, so an old key can be retired once a run reports none left. Counts by key id only.
// Exit 0 when nothing is left, 1 otherwise; a configuration problem exits 78.
import { createSealer, type Keyring, rewrapColumn, sealFields } from "@unset-sh/seal";
import { bootOrExit, connectionOf, defineConfig, oneOf, postgresFields, str } from "@unset-sh/server-kit";
import { SQL } from "bun";
import { createLogger, type Logger } from "./routes.ts";
import { createRewrapStores } from "./store.ts";

export const rewrapConfig = defineConfig({
  UNSET_ENV: oneOf(["dev", "test", "prod"]),
  UNSET_COMMIT: str({ pattern: /[0-9a-f]{40}/ }),
  ...postgresFields({ user: "door" }),
  ...sealFields,
});

/** Rewraps the door's columns and logs counts by key id; the total still on old keys. */
export async function rewrapDoor(pool: SQL, keyring: Keyring, log: Logger): Promise<number> {
  const sealer = createSealer(keyring);
  let left = 0;
  for (const [column, store] of Object.entries(createRewrapStores(pool))) {
    const counts = await rewrapColumn(store, sealer, keyring.active);
    for (const [kid, count] of counts.rewrapped) log.info("seal.rewrap_moved", { column: column, kid, count });
    for (const [kid, count] of counts.failed) log.warn("seal.rewrap_failed", { column: column, kid, count });
    if (counts.raced > 0) log.info("seal.rewrap_raced", { column: column, count: counts.raced });
    log.info("seal.rewrap_left", { column: column, count: counts.left });
    left += counts.left;
  }
  log.info("seal.rewrap_done", { kid: keyring.active, count: left });
  return left;
}

if (import.meta.main) {
  const config = bootOrExit(rewrapConfig);
  const log = createLogger({ service: "chat-door-rewrap", commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
  const pool = new SQL({
    adapter: "postgres",
    ...connectionOf(config),
    max: 1,
    connectionTimeout: 5,
    connection: { application_name: "chat-door-rewrap" },
  });
  try {
    process.exitCode = (await rewrapDoor(pool, config.SEAL_KEYRING, log)) === 0 ? 0 : 1;
  } finally {
    await pool.close();
  }
}
