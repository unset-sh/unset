// The Data list (apps/api/docs/domains.md) says for every store what the data export gives, what account deletion does
// and when it expires. A new table, Valkey key, job queue, record type or space fails here until it has its line. Needs a real Postgres
// (PGHOST, PGUSER) and fails, never skips, without one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { pluginSpacesOf, SPACE_COLLECTIONS } from "../../modules/account/export.ts";
import { SCOPE } from "../atproto/oauth/scopes.ts";
import { ERASED_SPACES, UNSET_RECORD_COLLECTIONS } from "../atproto/pds/space-repo.ts";
import type { Did } from "../../shared/identity/index.ts";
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

test("every job queue has a line, and every line's queue exists", async () => {
  const queues: string[] = [];
  for (const { file, text } of await sources("wiring")) {
    // Housekeeping names its jobs where it hands them to cleanup.ts, whose one start takes the name from there.
    if (file === "cleanup.ts") continue;
    const names = [
      ...text.matchAll(/\bjobs\??\.start\(\{\s*name: "([a-z-]+)"/g),
      ...text.matchAll(/\bjob: \{ jobs, name: "([a-z-]+)"/g),
    ].map((match) => match[1] ?? "");
    const starts = [...text.matchAll(/\bjobs\??\.start\(|\bstartCleanup\(\{/g)].length;
    expect({ file, starts: names.length }).toEqual({ file, starts });
    queues.push(...names);
  }
  expect(named("Jobs").toSorted()).toEqual(queues.toSorted());
});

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
