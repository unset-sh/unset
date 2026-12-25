// The Data list (apps/api/docs/domains.md) says for every store what the data export gives, what account deletion does
// and when it expires. A new table, Valkey key, job queue, record type or space fails here until it has its line. Needs a real Postgres
// (PGHOST, PGUSER) and Valkey (VALKEY_URL, VALKEY_PASSWORD), and fails, never skips, without them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginSpacesOf, SPACE_COLLECTIONS } from "../../modules/account/export.ts";
import { SCOPE } from "../atproto/oauth/scopes.ts";
import { ERASED_SPACES, UNSET_RECORD_COLLECTIONS } from "../atproto/pds/space-repo.ts";
import type { Did } from "../../shared/identity/index.ts";
import { clientOf } from "../valkey/client.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const src = new URL("../../", import.meta.url).pathname;
const docs = await Bun.file(new URL("../../../docs/domains.md", import.meta.url)).text();

/** The part of the page under the heading `title`. */
const section = (title: string) => (docs.split(`\n## ${title}\n`)[1] ?? "").split("\n## ")[0] ?? "";
const lines = (table: string) =>
  table.split("\n").filter((line) => line.startsWith("| ") && !/^\| (Store |Place |---)/.test(line));
const cellsOf = (line: string) =>
  line
    .slice(1)
    .split("|")
    .map((cell) => cell.trim());
const quoted = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");

/** The list's rows whose store starts with `kind`: every name in backticks there, and whether each cell is filled in. */
const rows = lines(section("Data list")).map((line) => {
  const [store = "", exported, erased, expiry] = cellsOf(line);
  return { store, names: quoted(store), exported, erased, expiry };
});
const named = (kind: string) => rows.filter((row) => row.store.startsWith(kind)).flatMap((row) => row.names);

/** Table names, where one without a schema has that of the name before it: "`auth.user`, `account`". */
const tables = rows.flatMap((row) => {
  let schema = "";
  return row.names.flatMap((name) => {
    if (/^[a-z]+\.[A-Za-z_]+$/.test(name)) schema = name.slice(0, name.indexOf(".") + 1);
    else if (schema === "" || !/^[A-Za-z_]+$/.test(name)) return [];
    return [name.startsWith(schema) ? name : schema + name];
  });
});

async function sources(folder: string) {
  const files = [...new Bun.Glob("*.ts").scanSync(src + folder)].filter((file) => !/test|check/.test(file)).toSorted();
  return Promise.all(files.map(async (file) => ({ file, text: await Bun.file(`${src}${folder}/${file}`).text() })));
}

let postgres: TestPostgres;
beforeAll(async () => {
  postgres = await startTestPostgres();
}, 30_000);
afterAll(() => postgres.stop());

test("every line says what is exported, what deletion does and when it expires", () => {
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((row) => !row.exported || !row.erased || !row.expiry).map((row) => row.store)).toEqual([]);
});

test("every table has a line, and every line's table exists", async () => {
  const found = await postgres.sql(
    await postgres.migratedDatabase(),
    `SELECT table_schema || '.' || table_name FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema', 'drizzle')`,
  );
  expect(tables.toSorted()).toEqual(found.split("\n").toSorted());
}, 60_000);

test("every Valkey key has a line, and every line's key exists", async () => {
  const keys: string[] = [];
  for (const { file, text } of await sources("libs/valkey")) {
    const found = [...text.matchAll(/`([a-z][a-z-]*:)\$\{/g)].map((match) => match[1] ?? "");
    keys.push(...found);
    // A file that takes a client names its keys as `word:${…}`, or this test cannot see them.
    const plumbing = ["client.ts", "counter.ts", "create.ts"].includes(file);
    if (text.includes("client: ValkeyClient") && !plumbing)
      expect({ file, keys: found }).not.toEqual({ file, keys: [] });
  }
  expect(named("Valkey").toSorted()).toEqual([...new Set(keys)].toSorted());
});

/** Every setting a queue depends on, for services that are never reached: these queues only have to be there. */
async function everythingOn(folder: string): Promise<Record<string, string>> {
  const file = async (name: string, value: string) => {
    await Bun.write(join(folder, name), value);
    return join(folder, name);
  };
  const database = await postgres.migratedDatabase();
  const [backend, auth, indexer] = await Promise.all(
    (["backend", "backend_auth", "indexer"] as const).map((role) => postgres.connectionAs(database, role)),
  );
  if (backend === undefined || auth === undefined || indexer === undefined) throw new Error("no roles");
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  const key = { kty, crv, x, y, d, kid: "k1", alg: "ES256", key_ops: ["sign"] };
  return {
    PATH: process.env.PATH ?? "",
    UNSET_ENV: "test",
    UNSET_SERVICE: "backend",
    UNSET_COMMIT: "1".repeat(40),
    WEB_ORIGIN: "https://unset.test",
    PG_HOST: backend.hostname,
    PG_PORT: String(backend.port),
    PG_DATABASE: database,
    PG_USER: backend.username,
    PG_PASSWORD_FILE: await file("pg", backend.password),
    PG_AUTH_USER: auth.username,
    PG_AUTH_PASSWORD_FILE: await file("pg-auth", auth.password),
    PG_INDEXER_USER: indexer.username,
    PG_INDEXER_PASSWORD_FILE: await file("pg-indexer", indexer.password),
    PG_POOL_MAX: "2",
    PG_SSLMODE: "disable",
    BETTER_AUTH_SECRETS_FILE: await file("auth", `1:${"s".repeat(48)}`),
    ATPROTO_OAUTH_KEYSET_FILE: await file("keyset", JSON.stringify({ keys: [key] })),
    SERVICE_SIGNING_KEY_FILE: await file("service", "1".repeat(64)),
    SEAL_KEYRING_FILE: await file(
      "seal",
      JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }),
    ),
    VALKEY_PASSWORD_FILE: await file("valkey", valkeyPassword),
    VALKEY_QUEUE_PASSWORD_FILE: await file("valkey-queue", valkeyPassword),
    IMAGE_WORKER_URL: NOBODY,
    PLUGIN_RUNNER_URL: NOBODY,
    PLUGIN_STORE_URL: NOBODY,
    PLUGIN_STORE_ACCESS_KEY_FILE: await file("plugin-store-key", "store"),
    PLUGIN_STORE_SECRET_KEY_FILE: await file("plugin-store-secret", "s".repeat(16)),
    PLUGIN_DATA_ACCESS_KEY_FILE: await file("plugin-data-key", "data"),
    PLUGIN_DATA_SECRET_KEY_FILE: await file("plugin-data-secret", "s".repeat(16)),
    OZONE_URL: NOBODY,
    OZONE_DID: "did:web:ozone.test",
    GROUP_HOST_URL: "https://groups.test",
  };
}
const NOBODY = "http://127.0.0.1:9";
const valkeyUrl = process.env.VALKEY_URL ?? "";
const valkeyPassword = process.env.VALKEY_PASSWORD ?? "";

const freePort = (): string => {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return String(port);
};

/** The queues the API makes when it starts with `env`, as Valkey's database `number`, which is this test's own, has them. */
async function queuesOf(env: Record<string, string>, number: number, wanted: readonly string[]) {
  const url = `${valkeyUrl}/${number}`;
  const valkey = clientOf({ url, password: valkeyPassword, timeoutMs: 1_000 });
  const metas = async () => (await valkey.send("KEYS", ["bull:*:meta"])) as string[];
  const old = await metas();
  if (old.length > 0) await valkey.send("DEL", old);
  const probe = freePort();
  const api = Bun.spawn(["bun", "src/main.ts"], {
    cwd: `${src}..`,
    env: {
      ...env,
      VALKEY_URL: url,
      VALKEY_QUEUE_URL: url,
      LISTEN_PORT: freePort(),
      PROBE_PORT: probe,
      PLUGIN_CALLS_PORT: freePort(),
    },
    stdout: "ignore",
    stderr: "inherit",
    timeout: 60_000,
  });
  try {
    const healthy = () =>
      fetch(`http://127.0.0.1:${probe}/health`).then(
        ({ status }) => status === 200,
        () => false,
      );
    const deadline = performance.now() + 40_000;
    while (!(await healthy())) {
      if (api.exitCode !== null || performance.now() > deadline) throw new Error("the API did not start");
      await Bun.sleep(100);
    }
    // Housekeeping starts each job once its first pass is over, so one more may come after all of `wanted`.
    let found: string[] = [];
    let since = performance.now();
    while (performance.now() < deadline) {
      const now = (await metas()).map((key) => key.slice("bull:".length, -":meta".length)).toSorted();
      if (!Bun.deepEquals(now, found)) [found, since] = [now, performance.now()];
      if (wanted.every((name) => found.includes(name)) && performance.now() - since > 2_000) break;
      await Bun.sleep(100);
    }
    return found;
  } finally {
    api.kill("SIGKILL");
    await api.exited;
    valkey.close();
  }
}

test("every job queue the API makes has a line, and every line's queue is made", async () => {
  if (valkeyUrl === "" || valkeyPassword === "") throw new Error("This test needs VALKEY_URL and VALKEY_PASSWORD.");
  const folder = await mkdtemp(join(tmpdir(), "data-list-"));
  try {
    const env = await everythingOn(folder);
    // One of the two index queues runs, by whether the API has the indexer's login (wiring/public-index.ts).
    const comparing = named("Jobs").filter((name) => name !== "index-confirm");
    expect(await queuesOf(env, 10, comparing)).toEqual(comparing.toSorted());
    const { PG_INDEXER_PASSWORD_FILE: _login, ...without } = env;
    const confirming = named("Jobs").filter((name) => name !== "index-compare");
    expect(await queuesOf(without, 11, confirming)).toEqual(confirming.toSorted());
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 120_000);

/** Each record type in each place it is kept: a space's type, or "repo" for a public one. */
const placed = lines(section("Records in the member's own account")).flatMap((line) => {
  const [place = "", types = "", exported = "", erased = ""] = cellsOf(line);
  const spaces = quoted(place);
  return (spaces.length === 0 ? ["repo"] : spaces).flatMap((where) =>
    quoted(types).map((type) => ({ type, at: `${where} ${type}`, exported, erased })),
  );
});
const unique = (names: readonly string[]) => [...new Set(names)].toSorted();

type Lexicon = { id: string; defs: { main?: { type?: string; collections?: string[] } } };
async function lexicons(type: string): Promise<Lexicon[]> {
  const folder = new URL("../../../../../packages/lexicons/lexicons/", import.meta.url).pathname;
  const files = [...new Bun.Glob("**/*.json").scanSync(folder)];
  const all = await Promise.all(files.map(async (file) => (await Bun.file(folder + file).json()) as Lexicon));
  return all.filter((lexicon) => lexicon.defs.main?.type === type);
}

test("every record type of any lexicon has a line, in every space that takes it, and every line's exists", async () => {
  expect(unique(placed.map(({ type }) => type))).toEqual(unique((await lexicons("record")).map(({ id }) => id)));
  const taken = (await lexicons("space")).flatMap(({ id, defs }) =>
    (defs.main?.collections ?? []).map((collection) => `${id} ${collection}`),
  );
  expect(unique(placed.map(({ at }) => at).filter((at) => !at.startsWith("repo ")))).toEqual(unique(taken));
});

test("every record type a sign-in may write in the public repo has a line there", () => {
  const written = SCOPE.split(" ").flatMap((scope) => (scope.startsWith("repo:") ? [scope.slice("repo:".length)] : []));
  expect(written.length).toBeGreaterThan(0);
  const listed = placed.map(({ at }) => at);
  expect(written.filter((type) => !listed.includes(`repo ${type}`))).toEqual([]);
});

test("the export reads exactly the record types whose line says so", async () => {
  const read = Object.entries(SPACE_COLLECTIONS).flatMap(([space, types]) => types.map((type) => `${space} ${type}`));
  // A plugin's space is read by a function of its own: whatever it gives for one stored value.
  const stored = await pluginSpacesOf(
    async () => ({ kept: [{ key: "a", values: { "k.a": 1 } }], more: false }),
    "did:plc:a" as Did,
  );
  for (const held of stored)
    if (held.available) read.push(...held.records.map((each) => `${held.space.split("/")[0]} ${each.collection}`));
  const said = placed.filter(({ exported }) => !exported.startsWith("Not exported (")).map(({ at }) => at);
  expect(unique(said)).toEqual(unique(read));
});

test("a deletion with the records goes through every space and record type whose line says so", () => {
  const goes = placed.filter(({ erased }) => erased.startsWith("With the records"));
  const spaces = goes.flatMap(({ at }) => (at.startsWith("repo ") ? [] : [at.split(" ")[0] ?? ""]));
  expect(unique(spaces)).toEqual(unique(ERASED_SPACES));
  // What stays is a named exception, with the reason in its line.
  const stays = placed.filter((each) => !goes.includes(each));
  expect(stays.filter(({ erased }) => !erased.startsWith("Not deleted: "))).toEqual([]);
  const gone = new Set(goes.map(({ type }) => type));
  expect([...gone].filter((type) => !UNSET_RECORD_COLLECTIONS.includes(type))).toEqual([]);
  const unsaid = UNSET_RECORD_COLLECTIONS.filter(
    (type) => !gone.has(type) && !stays.some((each) => each.type === type),
  );
  expect(unsaid).toEqual([]);
});
