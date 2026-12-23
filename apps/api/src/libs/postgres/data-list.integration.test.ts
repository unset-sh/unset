// The Data list (apps/api/docs/domains.md) says for every store what the data export gives, what account deletion does
// and when it expires. A new table, Valkey key or job queue fails here until it has its line. Needs a real Postgres
// (PGHOST, PGUSER) and fails, never skips, without one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const src = new URL("../../", import.meta.url).pathname;
const docs = await Bun.file(new URL("../../../docs/domains.md", import.meta.url)).text();

/** The list's rows whose store starts with `kind`: every name in backticks there, and whether each cell is filled in. */
const rows = docs
  .slice(docs.indexOf("\n## Data list\n"))
  .split("\n")
  .filter((line) => line.startsWith("| ") && !line.startsWith("| Store ") && !line.startsWith("| ---"))
  .map((line) => {
    const [store = "", exported, erased, expiry] = line
      .slice(1)
      .split("|")
      .map((cell) => cell.trim());
    return { store, names: [...store.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ""), exported, erased, expiry };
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
    const names = [...text.matchAll(/\bjobs\??\.start\(\{\s*name: "([a-z-]+)"/g)].map((match) => match[1] ?? "");
    // cleanup.ts starts each sweep's job under the name its caller gives.
    const given = [...text.matchAll(/\bjobs\??\.start\(\{\s*name,/g)].length;
    expect({ file, given }).toEqual({ file, given: file === "cleanup.ts" ? 1 : 0 });
    const starts = [...text.matchAll(/\bjobs\??\.start\(/g)].length;
    expect({ file, starts: names.length + given }).toEqual({ file, starts });
    queues.push(...names, ...[...text.matchAll(/\bname: "([a-z-]+)",\s*cron: /g)].map((match) => match[1] ?? ""));
  }
  expect(named("Jobs").toSorted()).toEqual(queues.toSorted());
});
