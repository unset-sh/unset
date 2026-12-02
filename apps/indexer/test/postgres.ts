// A disposable database for the indexer's store tests, on the Postgres PGHOST/PGPORT/PGUSER/PGPASSWORD name (the root
// compose's, or CI's `postgres-image`); none set fails the tests rather than skipping them. The schema is the API's
// migrations, applied in order as `migrator` from their SQL files, as apps/chat-door/test/postgres.ts does. Each run
// gives `indexer` and `backend` passwords only it knows.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";

const MIGRATIONS = join(import.meta.dir, "../../api/src/adapters/postgres/migrations");

function connect(database: string, username: string, password: string, max = 1) {
  const { PGHOST, PGPORT } = process.env;
  if (!PGHOST)
    throw new Error("The indexer's store tests need PGHOST and PGUSER (and PGPORT, PGPASSWORD) for a superuser.");
  return new SQL({
    adapter: "postgres",
    hostname: PGHOST,
    port: Number(PGPORT ?? 5432),
    username,
    password,
    database,
    max,
    tls: false,
  });
}

export async function startIndexDatabase() {
  const superuser = process.env.PGUSER ?? "";
  const admin = connect(process.env.PGDATABASE ?? "postgres", superuser, process.env.PGPASSWORD ?? "");
  const secret = () => randomBytes(24).toString("hex");
  const migrator = secret();
  await admin.unsafe(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
      CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;
  END $$`);
  await admin.unsafe(`ALTER ROLE migrator PASSWORD '${migrator}'`);
  const name = `t_index_${randomBytes(6).toString("hex")}`;
  await admin.unsafe(`CREATE DATABASE ${name} OWNER migrator`);
  const owner = connect(name, "migrator", migrator);
  for (const folder of readdirSync(MIGRATIONS)
    .filter((entry) => /^\d{14}_/.test(entry))
    .sort()) {
    await owner.unsafe(
      readFileSync(join(MIGRATIONS, folder, "migration.sql"), "utf8").replaceAll("--> statement-breakpoint", ""),
    );
  }
  await owner.close();
  const as = async (role: "indexer" | "backend") => {
    const password = secret();
    await admin.unsafe(`ALTER ROLE ${role} PASSWORD '${password}'`);
    return connect(name, role, password, 2);
  };
  const indexer = await as("indexer");
  const backend = await as("backend");
  return {
    indexer,
    backend,
    stop: async () => {
      await Promise.all([indexer.close(), backend.close()]);
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.close();
    },
  };
}
