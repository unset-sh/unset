// A disposable database for the door's store tests, migrated by packages/db's own runner, so the door is tested against
// the tables it runs on.
import { createSealer, type Keyring, parseKeyring } from "@unset-sh/seal";
import { adminConnection, startTestPostgres } from "@unset-sh/db/test-database";
import { SQL } from "bun";

export async function startDoorDatabase() {
  const postgres = await startTestPostgres();
  const name = await postgres.migratedDatabase();
  const pool = new SQL({ adapter: "postgres", ...(await postgres.connectionAs(name, "door")), max: 4 });
  return {
    pool,
    /** Runs `text` as the superuser in the test database. */
    asSuperuser: async (text: string): Promise<Record<string, string>[]> => {
      const client = adminConnection(name);
      try {
        return await client.unsafe(text);
      } finally {
        await client.close();
      }
    },
    stop: async () => {
      await pool.close();
      await postgres.stop();
    },
  };
}

/** A sealer over a fixed local-only keyring, for a store under test. */
export const testSealer = () =>
  createSealer(
    parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } })) as Keyring,
  );
