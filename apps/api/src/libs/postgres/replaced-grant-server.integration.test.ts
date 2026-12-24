// Migration `replaced_grant_server` on a database that already has grants waiting for their end: none is lost or
// written anew, the hourly cleanup takes them as before, and an API from before the migration goes on working on it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MIGRATIONS, migrate } from "@unset-sh/db/migrate";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import { createReplacedGrantStore } from "./replaced-grants.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const MIGRATION = "20261223210859_replaced_grant_server";
/** The shape of a sealed value; nothing opens it here. */
const SEALED = `a..${"b".repeat(16)}.c.${"d".repeat(22)}`;
const silent = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

let postgres: TestPostgres;
let before: string;
beforeAll(async () => {
  before = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS.dir, before, {
    recursive: true,
    filter: (path) => !/^\d{14}_/.test(basename(path)) || basename(path) < MIGRATION,
  });
  postgres = await startTestPostgres();
});
afterAll(async () => {
  rmSync(before, { recursive: true, force: true });
  await postgres?.stop();
});

test("20,000 grants that wait keep their rows, and are still taken five accounts at a time", async () => {
  const database = await postgres.migratedDatabase(before);
  const admin = (text: string) => postgres.sql(database, text);
  // As an earlier API writes them: 2,000 accounts with ten each, two hours old. It names no server.
  const insert = (from: number, to: number) => `
    INSERT INTO app.replaced_grant (id, did, jwe, replaced_at)
    SELECT gen_random_uuid(), 'did:plc:' || translate(lpad((n % 2000)::text, 24, '2'), '0189', 'abcd'), '${SEALED}',
      now() - interval '2 hours' - n * interval '1 millisecond' FROM generate_series(${from}, ${to}) n`;
  await admin(insert(1, 20_000));
  const rows = () =>
    admin(`SELECT count(*), md5(string_agg(id::text || did || jwe || replaced_at, ',' ORDER BY id)),
      pg_relation_filenode('app.replaced_grant') FROM app.replaced_grant`);
  const filled = await rows();
  expect(filled).toStartWith("20000|");

  const result = await migrate({
    connection: {
      hostname: postgres.host,
      port: postgres.port,
      database,
      username: "migrator",
      password: postgres.migratorPassword,
      tls: false,
    },
    ...MIGRATIONS,
    log: silent,
  });
  expect(result).toMatchObject({ ok: true });
  // The same file on disk: the table was not written anew, so nothing waited for that.
  expect(await rows()).toBe(filled);
  expect(await admin("SELECT count(*) FROM app.replaced_grant WHERE server IS NOT NULL")).toBe("0");

  const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
  if (keyring === undefined) throw new Error("test keyring did not parse");
  const pool = await postgres.connectAs(database, "backend");
  const store = createReplacedGrantStore({ pool, sealer: createJweSealer(keyring), log: silent });
  const taken: Did[] = [];
  for (let pass = 0; pass < 3; pass += 1) taken.push(...(await store.due(5)).map(({ did }) => did));
  expect(new Set(taken).size).toBe(15);
  expect(await admin("SELECT count(*) FROM app.replaced_grant WHERE tried_at IS NOT NULL")).toBe("15");

  await admin(insert(20_001, 20_001));
  expect(await admin("SELECT count(*) FROM app.replaced_grant")).toBe("20001");
}, 60_000);
