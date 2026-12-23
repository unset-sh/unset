// Erasing a member deletes their used-code tombstones and nobody else's, against the migrated database.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { forgetVerifications } from "./better-auth.ts";
import { createAuthDatabase } from "./database.ts";
import { silent } from "../postgres/test-log.ts";

let postgres: TestPostgres;
let database: string;
let authDatabase: ReturnType<typeof createAuthDatabase>;
const admin = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
});

afterAll(async () => {
  await authDatabase?.close();
  await postgres?.stop();
});

test("a member's used-code rows and named keys go; another member's, whose id starts the same, stay", async () => {
  for (const identifier of ["totp-used:u1:aa", "totp-used:u1:bb", "totp-used:u10:aa", "named-key"])
    await admin(
      `INSERT INTO auth.verification (id, identifier, value, "expiresAt") VALUES (gen_random_uuid(), '${identifier}', 'x', now())`,
    );
  await forgetVerifications(authDatabase.db, "u1", ["named-key"]);
  expect(await admin(`SELECT identifier FROM auth.verification`)).toBe("totp-used:u10:aa");
});
