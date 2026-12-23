// Plugin installations (plugin-installations.ts) against real Postgres as `backend`: saved state reads back, a save
// replaces the grants, removal deletes the row, one member's installation is not another's, and an operation this
// build does not offer grants nothing.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MIGRATIONS } from "@unset-sh/db/migrate";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { parseOccurrence, raiseFor } from "../../modules/plugins/events.ts";
import type { InstallationState } from "../../modules/plugins/broker.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import type { Pool } from "./pool.ts";
import { signUpAs } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { putInstallation } from "../../modules/plugins/test-ports.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());

const ALICE = `did:plc:${"a".repeat(24)}` as Did;
const BOB = `did:plc:${"b".repeat(24)}` as Did;
beforeEach(async () => {
  await postgres.empty(database);
  await signUpAs((sql) => postgres.sql(database, sql), asUser(ALICE), asUser(BOB));
});
const CHANGED = "sh.unset.plugin.event.profileChanged";

describe("plugin installations", () => {
  test("save, read back, replace and remove one member's installation", async () => {
    const store = createPluginInstallations(backend);
    expect(await store.get(ALICE, "hello")).toBeNull();
    await putInstallation(store, asUser(ALICE), "hello", {
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
    });
    expect(await store.get(ALICE, "hello")).toMatchObject({
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
    });
    expect(await store.get(BOB, "hello")).toBeNull();
    await putInstallation(store, asUser(ALICE), "hello", { enabled: false, operations: [] });
    const listed = (await store.list(ALICE)).get("hello");
    expect(listed).toMatchObject({ enabled: false, operations: [] });
    // The version is the one `get` and `held` give: a page that names it is held to it by both.
    expect(listed).toEqual((await store.get(ALICE, "hello")) ?? undefined);
    await store.remove(ALICE, "hello");
    expect(await store.list(ALICE)).toEqual(new Map());
  });

  test("every save is another version, a removal and a new install with the same grants included", async () => {
    const store = createPluginInstallations(backend);
    const state = { enabled: true, operations: ["sh.unset.plugin.notify"] as const };
    const versions: (string | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      await putInstallation(store, asUser(ALICE), "hello", state);
      versions.push((await store.get(ALICE, "hello"))?.version);
      expect((await store.get(ALICE, "hello"))?.version).toBe(versions[i] as string);
      if (i === 1) await store.remove(ALICE, "hello");
    }
    expect(new Set(versions).size).toBe(3);
    expect(versions).not.toContain(undefined);
  });

  test("a save decided on what no longer stands writes nothing, and of two at once one is written", async () => {
    const store = createPluginInstallations(backend);
    const save = (operations: InstallationState["operations"], since: string | null) =>
      store.save(asUser(ALICE), "hello", { enabled: true, operations }, since);
    const first = await save([CHANGED], null);
    expect(first).toBe((await store.get(ALICE, "hello"))?.version as string);
    expect(await save([], null)).toBeNull();
    const both = await Promise.all([save([], first), save([], first)]);
    expect(both.filter((version) => version === null)).toHaveLength(1);
    expect(await save([CHANGED], first)).toBeNull();
    expect((await store.get(ALICE, "hello"))?.operations).toEqual([]);
    const last = (await store.get(ALICE, "hello"))?.version ?? "";
    await store.remove(ALICE, "hello");
    expect(await save([CHANGED], last)).toBeNull();
    expect(await store.get(ALICE, "hello")).toBeNull();
  });

  test("an event names the installation it was raised for, though the plugin is installed again right after it is read", async () => {
    const store = createPluginInstallations(backend);
    const state = { enabled: true, operations: [CHANGED] as const };
    await putInstallation(store, asUser(ALICE), "hello", state);
    await putInstallation(store, asUser(ALICE), "off", { ...state, enabled: false });
    await putInstallation(store, asUser(BOB), "hello", state);
    const raisedFor = (await store.get(ALICE, "hello"))?.version;
    const reinstalling: typeof store = {
      ...store,
      held: async (did) => {
        const read = await store.held(did);
        await store.remove(ALICE, "hello");
        await putInstallation(store, asUser(ALICE), "hello", state);
        return read;
      },
    };
    const asked: (string | undefined)[] = [];
    const ports = {
      installations: reinstalling,
      release: async () => "p.0",
      enqueue: async (id: string) => void asked.push(parseOccurrence(id)?.version),
    };
    await raiseFor(ports, ALICE, CHANGED, "2026-12-08T01:02:03.000Z");
    expect(asked).toEqual([raisedFor]);
    expect((await store.get(ALICE, "hello"))?.version).not.toBe(raisedFor);
  });

  test("an event about a member whose erasure began asks for no run", async () => {
    const store = createPluginInstallations(backend);
    await putInstallation(store, asUser(ALICE), "hello", { enabled: true, operations: [CHANGED] });
    await postgres.sql(
      database,
      `INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${ALICE}', now(), 'deletion')`,
    );
    const asked: string[] = [];
    await raiseFor(
      { installations: store, release: async () => "p.0", enqueue: async (id) => void asked.push(id) },
      ALICE,
      CHANGED,
      "2026-12-08T01:02:03.000Z",
    );
    expect(asked).toEqual([]);
  });

  test("keeps the author consented to, and reads a row without one as from before it was kept", async () => {
    const store = createPluginInstallations(backend);
    await putInstallation(store, asUser(ALICE), "hello", { enabled: true, operations: [], author: "did:web:unset.sh" });
    expect(await store.get(ALICE, "hello")).toMatchObject({
      enabled: true,
      operations: [],
      author: "did:web:unset.sh",
    });
    await postgres.sql(database, `UPDATE app.plugin_installation SET author = NULL`);
    const unnamed = await store.get(ALICE, "hello");
    expect(unnamed).toMatchObject({ enabled: true, operations: [] });
    expect(unnamed).not.toHaveProperty("author");
  });

  test("an operation the build no longer offers is not read as granted", async () => {
    await postgres.sql(
      database,
      `INSERT INTO app.plugin_installation (did, plugin, enabled, operations, updated_at)
         VALUES ('${BOB}', 'hello', true, '["sh.unset.plugin.profile.read", "account.delete@1"]', now())`,
    );
    expect(await createPluginInstallations(backend).get(BOB, "hello")).toMatchObject({
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
    });
  });

  test("the grants of the withdrawn events go, and what the member allowed besides them stays as it was", async () => {
    await postgres.sql(
      database,
      `INSERT INTO app.plugin_installation (did, plugin, enabled, operations, updated_at) VALUES
         ('${ALICE}', 'both', true, '["sh.unset.plugin.event.hourly","sh.unset.plugin.notify","sh.unset.plugin.event.daily"]', '2026-01-01Z'),
         ('${ALICE}', 'none', false, '["sh.unset.plugin.notify"]', '2026-01-01Z')`,
    );
    const migration = "20261222220313_withdrawn_plugin_events/migration.sql";
    await postgres.sql(database, await Bun.file(join(MIGRATIONS.dir, migration)).text());
    expect(
      await backend`SELECT plugin, enabled, operations, updated_at = '2026-01-01Z' AS untouched
                      FROM app.plugin_installation WHERE did = ${ALICE} ORDER BY plugin`,
    ).toEqual([
      { plugin: "both", enabled: true, operations: ["sh.unset.plugin.notify"], untouched: true },
      { plugin: "none", enabled: false, operations: ["sh.unset.plugin.notify"], untouched: true },
    ]);
  });

  test("a member being erased has no installation to run, while the erasure still finds what to delete", async () => {
    const store = createPluginInstallations(backend);
    const state: InstallationState = { enabled: true, operations: ["sh.unset.plugin.notify"] };
    await putInstallation(store, asUser(ALICE), "hello", state);
    await putInstallation(store, asUser(BOB), "hello", state);
    await postgres.sql(
      database,
      `INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${ALICE}', now(), 'deletion')`,
    );
    expect(await store.get(ALICE, "hello")).toBeNull();
    expect(await store.get(BOB, "hello")).toMatchObject(state);
    expect([...(await store.list(ALICE))]).toMatchObject([["hello", state]]);
  });
});
