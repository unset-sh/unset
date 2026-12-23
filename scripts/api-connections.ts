// What the API may open on Postgres, read from where it is set: the pools in its source, and each login's limit in the
// migrations. For staging-connection-budget.test.ts.
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "..");

/** The connections of one API copy's lock pools of a fixed size, together (apps/api libs/postgres/create.ts). */
export async function fixedPools(): Promise<number> {
  const create = await Bun.file(join(ROOT, "apps/api/src/libs/postgres/create.ts")).text();
  const made = [...create.matchAll(/: pool\("[\w-]+", ([^)]+)\)/g)].map(([, max]) => max ?? "");
  const fixed = made.filter((max) => max !== "config.LOCK_POOL_MAX").map(Number);
  if (fixed.length === 0 || !fixed.every(Number.isInteger)) throw new Error(`pools not understood: ${made.join()}`);
  return fixed.reduce((sum, max) => sum + max, 0);
}

/** Each login's own limit, from the last migration that sets it. */
export async function loginLimits(): Promise<Record<string, number>> {
  const migrations = join(ROOT, "packages", "db", "migrations");
  const limits: Record<string, number> = {};
  for (const file of [...new Glob("*/migration.sql").scanSync(migrations)].sort()) {
    const sql = await Bun.file(join(migrations, file)).text();
    for (const [, role = "", limit] of sql.matchAll(/^\s*\('(\w+)', true, (\d+), /gm)) limits[role] = Number(limit);
    for (const [, role = "", limit] of sql.matchAll(/^\s*ALTER ROLE (\w+) (?:LOGIN )?CONNECTION LIMIT (\d+);$/gm))
      limits[role] = Number(limit);
  }
  return limits;
}
