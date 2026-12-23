// `bun run seal:rewrap`: moves every value of the API's sealed columns onto the keyring's active key, so an old key can
// be retired once a run reports none left. It runs as `backend` with the API's own keyring. The door's columns are
// sealed under the door's keyring and moved by its own command (apps/chat-door/src/rewrap.ts); a column with a `form`
// holds no keyring value and a `retired` one is no longer read, so both are skipped. Exit 0 when nothing is left, 1 otherwise; a configuration problem exits 78.
import { createJweSealer, jweUnder, type Keyring, type RewrapStore, resealColumn, sealFields } from "@unset-sh/seal";
import { bootOrExit, defineConfig, oneOf, str } from "@unset-sh/server-kit";
import { createLogger, type Logger } from "../../shared/log/index.ts";
import { connectionOf, postgresFields } from "./config.ts";
import { createPool, type Pool } from "./pool.ts";
import { contextIn, SEALED_COLUMNS, type SealedRegistry } from "./sealed-columns.ts";

const DOOR_SCHEMA = "door.";

export const rewrapConfig = defineConfig({
  UNSET_ENV: oneOf(["dev", "test", "prod"]),
  UNSET_COMMIT: str({ pattern: /[0-9a-f]{40}/ }),
  ...postgresFields,
  ...sealFields,
});

/** One registered column as a rewrap store; its names come only from the checked registry, quoted as identifiers. */
export function columnStore(pool: Pool, column: string, rowKey: string): RewrapStore {
  const table = pool(column.slice(0, column.lastIndexOf(".")));
  const value = pool(column.slice(column.lastIndexOf(".") + 1));
  const key = pool(rowKey);
  return {
    stale: (active, after, limit) => pool`
      SELECT ${key}::text AS key, ${value}::text AS value FROM ${table}
       WHERE NOT starts_with(${value}::text, ${jweUnder(active)}) AND ${key}::text > ${after}
       ORDER BY 1 LIMIT ${limit}`,
    swap: async (row, next) =>
      (
        (await pool`
        UPDATE ${table} SET ${value} = ${next}
         WHERE ${key}::text = ${row.key} AND ${value}::text = ${row.value} RETURNING 1`) as unknown[]
      ).length === 1,
    left: async (active) =>
      (
        (await pool`
        SELECT count(*)::int AS left FROM ${table} WHERE NOT starts_with(${value}::text, ${jweUnder(active)})`) as [
          { left: number },
        ]
      )[0].left,
  };
}

/** Rewraps each keyring column of `registry` the API owns and logs counts by key id; the total left on old keys. */
export async function rewrapSealedColumns(options: {
  readonly pool: Pool;
  readonly keyring: Keyring;
  readonly log: Logger;
  readonly registry?: SealedRegistry;
}): Promise<number> {
  const { pool, log, registry = SEALED_COLUMNS } = options;
  // The names the API seals under (wiring/atproto-runtime.ts).
  const keyring = options.keyring.namedByKey();
  const sealer = createJweSealer(keyring);
  let left = 0;
  for (const [column, { rowKey, form, retired }] of Object.entries(registry)) {
    if (column.startsWith(DOOR_SCHEMA)) continue;
    if (form !== undefined || retired) {
      log.info("seal.rewrap_skipped", { column, kind: form ?? "retired" });
      continue;
    }
    const counts = await resealColumn(
      columnStore(pool, column, rowKey),
      sealer,
      (key) => contextIn(registry, column, key),
      keyring.active,
    );
    for (const [kid, count] of counts.rewrapped) log.info("seal.rewrap_moved", { column, kid, count });
    for (const [kid, count] of counts.failed) log.warn("seal.rewrap_failed", { column, kid, count });
    if (counts.raced > 0) log.info("seal.rewrap_raced", { column, count: counts.raced });
    log.info("seal.rewrap_left", { column, count: counts.left });
    left += counts.left;
  }
  log.info("seal.rewrap_done", { kid: keyring.active, count: left });
  return left;
}

if (import.meta.main) {
  const cfg = bootOrExit(rewrapConfig);
  const log = createLogger({ service: "seal-rewrap", commit: cfg.UNSET_COMMIT, env: cfg.UNSET_ENV });
  const pool = createPool({ connection: connectionOf(cfg), service: "seal-rewrap", max: 1, connectTimeoutS: 5 });
  try {
    process.exitCode = (await rewrapSealedColumns({ pool, keyring: cfg.SEAL_KEYRING, log })) === 0 ? 0 : 1;
  } finally {
    await pool.close();
  }
}
