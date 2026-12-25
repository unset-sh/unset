// `sql.unsafe` sends text as written, with no parameter binding, so only packages/db may call it: its migration
// runner, which runs reviewed files, its role password sync, its test databases and `compile`. packages/db `compile`
// sends the text Drizzle builds (`toSQL()`) with its values as an array, which Bun binds as `$1`, `$2`, so no value
// reaches the text. Every other query goes through Drizzle as well (decision 0017), save in the files named below,
// which ask Bun's client itself.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../../../..");

/** Whether `source` takes `unsafe` from a client: called, handed on, by its name in brackets or out of the client. */
const takesUnsafe = (source: string) =>
  /\.unsafe\b|\[\s*["'`]unsafe["'`]\s*\]|\{[^{}]*\bunsafe\b[^{}]*\}\s*=[^=>]/.test(source);

/** The files under `folder` that call it, tests aside. */
async function callersIn(folder: string): Promise<string[]> {
  const callers: string[] = [];
  for await (const path of new Glob("{src,scripts}/**/*.ts").scan(join(ROOT, folder))) {
    if (/\.(test|check)\.ts$/.test(path)) continue;
    if (takesUnsafe(await Bun.file(join(ROOT, folder, path)).text())) callers.push(path);
  }
  return callers;
}

describe("sql.unsafe", () => {
  test.each([
    "await sql.unsafe(`SELECT ${name}`)",
    "await pool.unsafe<Row[]>(text, values)",
    "await pool\n  .unsafe (text)",
    "await client?.unsafe(text)",
    "const send = pool.unsafe.bind(pool);",
    'await pool["unsafe"](text)',
    "const { unsafe } = pool;",
    "const { begin, unsafe: send } = pool;",
  ])("is seen in %s", (source) => expect(takesUnsafe(source)).toBe(true));

  test.each([
    "await db.execute(sql`SELECT 1`)",
    'if (name === "unsafe") return listen;',
    "const reason = { unsafe: true };",
    "// an unsafe (unchecked) name",
    "isUnsafe(url)",
    "url.unsafely(1)",
  ])("is not seen in %s", (source) => expect(takesUnsafe(source)).toBe(false));

  test("appears in no API source", async () => {
    // One test process passes on the text `compile` made, to see when a write is refused.
    expect(await callersIn("apps/api")).toEqual(["src/wiring/test-stopping-process.ts"]);
  });

  test("is found where it is allowed, so the same scan would find it here", async () => {
    expect((await callersIn("packages/db")).toSorted()).toEqual(["src/db.ts", "src/roles.ts", "src/test-database.ts"]);
  });
});

/** The files that still ask a pool or its transaction itself, each with why. Take a name out once its file has moved. */
const NATIVE = {
  "libs/postgres/lock.ts": "advisory locks, which Drizzle cannot hold a session for",
  "libs/postgres/chat-account-store.ts": "chat's own",
  "libs/postgres/chat-jti-store.ts": "chat's own",
  "libs/postgres/chat-session-end-store.ts": "chat's own",
} as const;

/** Whether `source` has a query on a pool or its transaction, or hands one on under Drizzle's own name for its tag. */
const asksPool = (source: string) =>
  /(?<![\w.$`])(\w*[pP]ool|tx)(<[^`;]*>)?`|\.(\w*[pP]ool|tx)(<[^`;]*>)?`\s*[A-Z]{3}|\bsql: (Pool|SQL|TransactionSQL)\b/.test(
    source,
  );

test.each([
  "await pool`SELECT 1`",
  "await tx`\n  UPDATE app.member SET at = now()`",
  "const rows = await readPool<Row[]>`SELECT did FROM app.member`",
  "await ports.pool`SELECT 1`",
  "async function read(sql: Pool) {",
  "pool.begin(async (sql: TransactionSQL) => sql`SELECT 1`)",
])("a query on the pool itself is seen in %s", (source) => expect(asksPool(source)).toBe(true));

test.each([
  "await db.execute(sql`SELECT 1`)",
  "await db.transaction(async (tx) => tx.execute(sql`SELECT 1`))",
  "await tx.select().from(member)",
  "/** Closes `pool` and `ports.pool` at the end. */",
  "const name = `${pool}`;",
  "const { sql } = drizzle;",
])("no query on the pool itself is seen in %s", (source) => expect(asksPool(source)).toBe(false));

test("only the files named here ask a pool itself; every other query goes through Drizzle", async () => {
  const src = join(ROOT, "apps/api/src");
  const native: string[] = [];
  for await (const path of new Glob("**/*.ts").scan(src)) {
    if (/\.(test|check)\.ts$|(^|\/)test-/.test(path)) continue;
    const text = await Bun.file(join(src, path)).text();
    if (asksPool(text)) native.push(path);
  }
  expect(native.toSorted()).toEqual(Object.keys(NATIVE).toSorted());
});
