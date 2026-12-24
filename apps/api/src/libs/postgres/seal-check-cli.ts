// `bun src/libs/postgres/seal-check-cli.ts`: whether the API's keyring opens every sealed value the API's columns hold.
// After a restore, deploy/environments/k3s-staging/restore.sh asks this before the edge opens: the values were sealed with
// the keys of their day. It opens each one in memory, changes nothing and says how many of which column stay closed, by
// key id. The door's columns are sealed with the door's own keys, and `backend` cannot read them.
// Exit 0 when all open, 1 otherwise; a configuration problem exits 78.
import { createJweSealer, type Keyring, jweKid, REWRAP_BATCH, SealError } from "@unset-sh/seal";
import { bootOrExit } from "@unset-sh/server-kit";
import { createLogger, type Logger } from "../../shared/log/index.ts";
import { connectionOf } from "./config.ts";
import { createPool, type Pool } from "./pool.ts";
import { columnStore, rewrapConfig } from "./rewrap-cli.ts";
import { keyringColumns, SEALED_COLUMNS, storedContextIn } from "./sealed-columns.ts";

/** No key goes by this name (`namedByKey`), so every value counts as not under it. */
const NO_KEY = "none";

export async function countClosed(options: {
  readonly pool: Pool;
  readonly keyring: Keyring;
  readonly log: Logger;
}): Promise<number> {
  const { pool, log } = options;
  const sealer = createJweSealer(options.keyring.namedByKey());
  let all = 0;
  for (const [column, row] of keyringColumns(SEALED_COLUMNS)) {
    const store = columnStore(pool, column, row);
    const closed = new Map<string, number>();
    let after = "";
    for (;;) {
      const rows = await store.stale(NO_KEY, after, REWRAP_BATCH);
      for (const { key, value } of rows) {
        after = key;
        try {
          await sealer.unseal(value, storedContextIn(SEALED_COLUMNS, column, key));
        } catch (error) {
          if (!(error instanceof SealError)) throw error;
          const kid = jweKid(value) ?? "?";
          closed.set(kid, (closed.get(kid) ?? 0) + 1);
        }
      }
      if (rows.length < REWRAP_BATCH) break;
    }
    for (const [kid, count] of closed) {
      log.warn("seal.check_closed", { column, kid, count });
      all += count;
    }
  }
  log.info("seal.check_done", { count: all });
  return all;
}

if (import.meta.main) {
  const cfg = bootOrExit(rewrapConfig);
  const log = createLogger({ service: "seal-check", commit: cfg.UNSET_COMMIT, env: cfg.UNSET_ENV });
  const pool = createPool({ connection: connectionOf(cfg), service: "seal-check", max: 1, connectTimeoutS: 5, log });
  try {
    process.exitCode = (await countClosed({ pool, keyring: cfg.SEAL_KEYRING, log })) === 0 ? 0 : 1;
  } finally {
    await pool.close();
  }
}
