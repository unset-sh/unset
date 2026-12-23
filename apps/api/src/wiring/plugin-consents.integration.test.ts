// A consent that lapses, or loses storing because the plugin no longer asks for it, on real Postgres: a write the plugin
// was allowed before must not reach the member's data server after it. Needs PGHOST and PGUSER.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { OperationName } from "@unset-sh/plugin-contract";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createConsentUpkeep } from "../modules/plugins/consents.ts";
import { createSpaceValues } from "../modules/plugins/space-values.ts";
import { memoryDeletions, memorySpaces } from "../modules/plugins/test-ports.ts";
import type { Did } from "../shared/identity/index.ts";

const [ME, OTHER] = ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did];
const PLUGIN = { author: "did:web:unset.sh", name: "hello" };
const [READ, WRITE] = ["sh.unset.plugin.storage.read", "sh.unset.plugin.storage.write"] as const;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres.stop());
beforeEach(async () => {
  await postgres.sql(database, "DELETE FROM app.plugin_installation");
  for (const did of [ME, OTHER])
    await postgres.sql(
      database,
      `INSERT INTO app.plugin_installation (did, plugin, enabled, operations, author, updated_at)
       VALUES ('${did}', 'hello', true, '["${READ}","${WRITE}"]', '${PLUGIN.author}', now() - interval '3 days')`,
    );
});

/** Members' spaces, and a write of ME's that was allowed and stays on its way until `land`. */
async function writeUnderWay() {
  const store = createPluginInstallations(pool);
  const { spaces, held, state } = memorySpaces();
  const values = createSpaceValues({
    spaces,
    deletions: memoryDeletions().deletions,
    installations: store,
    countWrite: () => Promise.resolve(true),
  });
  const allowed = async (did: Did) => {
    const now = await store.get(did, PLUGIN.name);
    return now?.enabled === true && now.askAgain !== true && now.operations.includes(WRITE);
  };
  const write = (did: Did, key: string) => values.store.write(did, PLUGIN, key, { n: 1 }, () => allowed(did));
  for (const did of [ME, OTHER]) expect(await write(did, "first")).toBe("ok");

  const [sent, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const { change } = spaces;
  Object.assign(spaces, {
    change: async (...args: Parameters<typeof change>) => {
      Object.assign(spaces, { change });
      sent.resolve();
      await go.promise;
      return change(...args);
    },
  });
  const late = write(ME, "late").catch((error: unknown) => error);
  await sent.promise;
  return {
    store,
    held,
    state,
    write,
    /** Settles consents with what is approved: the plugin asking for these, or nothing. */
    settle: (operations: readonly OperationName[] | undefined) =>
      createConsentUpkeep(
        () => Promise.resolve(operations === undefined ? [] : [{ ...PLUGIN, operations }]),
        store,
        values.endWrites,
      )(),
    land: async () => {
      go.resolve();
      return late;
    },
    keysOf: (did: Did) => [...(held.get(`${did}/hello:${PLUGIN.author}`)?.values.keys() ?? [])],
    fenceOf: (did: Did) => held.get(`${did}/hello:${PLUGIN.author}`)?.fence,
  };
}

test.each([
  { how: "the plugin is approved no longer", operations: undefined },
  { how: "the approved plugin asks for storing no longer", operations: [READ] },
])("a write allowed before does not land once $how", async ({ operations }) => {
  const { settle, land, keysOf } = await writeUnderWay();
  expect(await settle(operations)).toBe(2);
  expect(await land()).toBe("denied");
  expect(keysOf(ME)).toEqual(["k.first"]);
});

test("a data server that is away is told at a later pass, and nobody is told twice", async () => {
  const { settle, state, land, keysOf, fenceOf } = await writeUnderWay();
  const before = fenceOf(OTHER);
  state.away = true;
  await expect(settle([READ])).rejects.toThrow("2 plugins' writes not ended");
  state.away = false;
  expect(fenceOf(OTHER)).toBe(before);
  // Nothing changes in the consents any more, and still both are told.
  expect(await settle([READ])).toBe(0);
  const told = fenceOf(OTHER);
  expect(told).not.toBe(before);
  expect(await land()).toBe("denied");
  expect(keysOf(ME)).toEqual(["k.first"]);
  expect(await settle([READ])).toBe(0);
  expect(fenceOf(OTHER)).toBe(told);
});

test("one member's data server being away keeps nobody else's writes going", async () => {
  const { settle, land, keysOf, held, store } = await writeUnderWay();
  held.delete(`${OTHER}/hello:${PLUGIN.author}`);
  held.set(`${OTHER}/hello:${PLUGIN.author}`, {
    get fence(): number {
      throw new Error("away");
    },
    values: new Map(),
  });
  await expect(settle(undefined)).rejects.toThrow("1 plugins' writes not ended");
  expect(await land()).toBe("denied");
  expect(keysOf(ME)).toEqual(["k.first"]);
  expect((await store.writesToEnd()).map(({ did }) => did)).toEqual([OTHER]);
});

test("a member who accepts it again before their server was told keeps storing, and their server is still told", async () => {
  const { settle, state, land, store, write, keysOf } = await writeUnderWay();
  state.away = true;
  await expect(settle(undefined)).rejects.toThrow();
  state.away = false;
  await postgres.sql(database, "UPDATE app.plugin_installation SET ask_again = false, updated_at = now()");
  expect(await settle([READ, WRITE])).toBe(0);
  expect(await land()).toBe("ok");
  expect(await write(ME, "new")).toBe("ok");
  expect(keysOf(ME)).toEqual(["k.first", "k.late", "k.new"]);
  expect(await store.writesToEnd()).toEqual([]);
});

test("a plugin that never might store, and a consent that keeps storing, leave nobody's server to be told", async () => {
  await postgres.sql(
    database,
    `UPDATE app.plugin_installation SET operations = '["${READ}"]' WHERE did = '${ME}';
     UPDATE app.plugin_installation SET operations = '["${READ}","${WRITE}"]' WHERE did = '${OTHER}'`,
  );
  const store = createPluginInstallations(pool);
  const told: Did[] = [];
  const settle = (operations: readonly OperationName[] | undefined) =>
    createConsentUpkeep(
      () => Promise.resolve(operations === undefined ? [] : [{ ...PLUGIN, operations }]),
      store,
      (did) => Promise.resolve(void told.push(did)),
    )();
  expect(await settle([WRITE])).toBe(2);
  expect(told).toEqual([]);
  expect(await settle(undefined)).toBe(2);
  expect(told).toEqual([OTHER]);
});

test("a write sent more than a day ago has ended by itself, so a server that never answers is not asked for ever", async () => {
  const { settle, state, store } = await writeUnderWay();
  state.away = true;
  await expect(settle(undefined)).rejects.toThrow();
  await postgres.sql(database, "UPDATE app.plugin_installation SET updated_at = now() - interval '25 hours'");
  expect(await store.writesToEnd()).toEqual([]);
  expect(await settle(undefined)).toBe(0);
});
