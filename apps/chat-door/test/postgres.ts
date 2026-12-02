// A disposable database for the door's store tests, on the Postgres PGHOST/PGPORT/PGUSER/PGPASSWORD name (the root
// compose's, or CI's `postgres-image`); none set fails the tests rather than skipping them. The schema is the API's
// migrations, applied in order as `migrator` from their SQL files (apps/api owns and applies them; this reads them,
// so the door is tested against the same tables). Each run gives `door` a password only it knows.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createSealer, type Keyring, parseKeyring } from "@unset-sh/seal";
import { SQL } from "bun";

const MIGRATIONS = join(import.meta.dir, "../../api/src/adapters/postgres/migrations");

function connect(database: string, username: string, password: string, max = 1) {
  const { PGHOST, PGPORT } = process.env;
  if (!PGHOST)
    throw new Error("The door's store tests need PGHOST and PGUSER (and PGPORT, PGPASSWORD) for a superuser.");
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

export async function startDoorDatabase() {
  const superuser = process.env.PGUSER ?? "";
  const admin = connect(process.env.PGDATABASE ?? "postgres", superuser, process.env.PGPASSWORD ?? "");
  const secret = () => randomBytes(24).toString("hex");
  const migrator = secret();
  const door = secret();
  await admin.unsafe(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
      CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;
  END $$`);
  await admin.unsafe(`ALTER ROLE migrator PASSWORD '${migrator}'`);
  const name = `t_door_${randomBytes(6).toString("hex")}`;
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
  await admin.unsafe(`ALTER ROLE door PASSWORD '${door}'`);
  const pool = connect(name, "door", door, 4);
  return {
    pool,
    /** Runs `text` as the superuser in the test database. */
    asSuperuser: async (text: string): Promise<Record<string, string>[]> => {
      const client = connect(name, superuser, process.env.PGPASSWORD ?? "");
      try {
        return await client.unsafe(text);
      } finally {
        await client.close();
      }
    },
    stop: async () => {
      await pool.close();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.close();
    },
  };
}

/** A sealer over a fixed local-only keyring, for a store under test. */
export const testSealer = () =>
  createSealer(
    parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } })) as Keyring,
  );
