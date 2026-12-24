// `bun run seal:rewrap`: moves every value of the API's sealed columns onto the keyring's active key, so an old key can
// be retired once a run reports none left. It runs as `backend` with the API's own keyring. The door's columns are
// sealed under the door's keyring and moved by its own command (apps/chat-door/src/rewrap.ts); a column with a `form`
// holds no keyring value and a `retired` one is no longer read, so both are skipped. Exit 0 when nothing is left, 1 otherwise; a configuration problem exits 78.
// Raw SQL, since the table and columns come from the registry; each is quoted as an identifier.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { createJweSealer, jweUnder, type Keyring, type RewrapStore, resealColumn, sealFields } from "@unset-sh/seal";
import { bootOrExit, defineConfig, oneOf, str } from "@unset-sh/server-kit";
import { createLogger, type Logger } from "../../shared/log/index.ts";
import { connectionOf, postgresFields } from "./config.ts";
import { createPool, type Pool } from "./pool.ts";
import { SEALED_COLUMNS, type SealedRegistry, type SealedRow, storedContextIn } from "./sealed-columns.ts";

const DOOR_SCHEMA = "door.";

export const rewrapConfig = defineConfig({
  UNSET_ENV: oneOf(["dev", "test", "prod"]),
  UNSET_COMMIT: str({ pattern: /[0-9a-f]{40}/ }),
  ...postgresFields,
  ...sealFields,
});

/** One registered column as a rewrap store; its names come only from the checked registry, quoted as identifiers. */
export function columnStore(pool: Pool, column: string, { rowKey, owner }: SealedRow): RewrapStore {
  const db = createDb(pool);
  const [schema = "", name = "", field = ""] = column.split(".");
  const table = sql`${sql.identifier(schema)}.${sql.identifier(name)}`;
  const value = sql.identifier(field);
  // As `ownedKey` writes it.
  const key =
    owner === undefined
      ? sql`${sql.identifier(rowKey)}::text`
      : sql`(coalesce(${sql.identifier(owner)}::text, '') || ' ' || ${sql.identifier(rowKey)}::text)`;
  return {
    stale: (active, after, limit) =>
      db.execute(sql`
      SELECT ${key} AS key, ${value}::text AS value FROM ${table}
       WHERE NOT starts_with(${value}::text, ${jweUnder(active)}) AND ${key} > ${after}
       ORDER BY 1 LIMIT ${limit}`),
    swap: async (row, next) =>
      (
        await db.execute(sql`
        UPDATE ${table} SET ${value} = ${next}
         WHERE ${key} = ${row.key} AND ${value}::text = ${row.value} RETURNING 1`)
      ).length === 1,
    left: async (active) => {
      const [row] = await db.execute<{ left: number }>(sql`
        SELECT count(*)::int AS left FROM ${table} WHERE NOT starts_with(${value}::text, ${jweUnder(active)})`);
      if (row === undefined) throw new Error("postgres: no count");
      return row.left;
    },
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
  for (const [column, row] of Object.entries(registry)) {
    if (column.startsWith(DOOR_SCHEMA)) continue;
    const { form, retired } = row;
    if (form !== undefined || retired) {
      log.info("seal.rewrap_skipped", { column, kind: form ?? "retired" });
      continue;
    }
    const counts = await resealColumn(
      columnStore(pool, column, row),
      sealer,
      (key) => storedContextIn(registry, column, key),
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
  const pool = createPool({ connection: connectionOf(cfg), service: "seal-rewrap", max: 1, connectTimeoutS: 5, log });
  try {
    process.exitCode = (await rewrapSealedColumns({ pool, keyring: cfg.SEAL_KEYRING, log })) === 0 ? 0 : 1;
  } finally {
    await pool.close();
  }
}
