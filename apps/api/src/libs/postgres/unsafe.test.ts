// `sql.unsafe` sends text as written, with no parameter binding, so only packages/db may call it: its migration
// runner, which runs reviewed files, its role password sync, its test databases and `compile`. packages/db `compile`
// sends the text Drizzle builds (`toSQL()`) with its values as an array, which Bun binds as `$1`, `$2`, so no value
// reaches the text. Every other query goes through Drizzle as well (decision 0017), save in the files named below,
// which ask Bun's client itself.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../../../..");

/** The files under `folder` that call it, tests aside. */
async function callersIn(folder: string): Promise<string[]> {
  const callers: string[] = [];
  for await (const path of new Glob("{src,scripts}/**/*.ts").scan(join(ROOT, folder))) {
    if (path.endsWith(".test.ts")) continue;
    if (/\.unsafe\s*\(/.test(await Bun.file(join(ROOT, folder, path)).text())) callers.push(path);
  }
  return callers;
}

describe("sql.unsafe", () => {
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
  "libs/postgres/erased-members.ts": "moves with the leases that replace some of its locks",
  "libs/postgres/member-rows.ts": "moves with the leases that replace some of its locks",
  "libs/postgres/group-grants.ts": "moves with the leases, which change it",
  "libs/postgres/chat-account-store.ts": "chat's own",
  "libs/postgres/chat-jti-store.ts": "chat's own",
  "libs/postgres/chat-session-end-store.ts": "chat's own",
} as const;

test("only the files named here ask a pool itself; every other query goes through Drizzle", async () => {
  const src = join(ROOT, "apps/api/src");
  const native: string[] = [];
  for await (const path of new Glob("**/*.ts").scan(src)) {
    if (/\.(test|check)\.ts$|(^|\/)test-/.test(path)) continue;
    const text = await Bun.file(join(src, path)).text();
    // A query on a pool or its transaction, or one of them handed on under Drizzle's own name for its tag.
    if (/(?<![\w.$`])(\w*[pP]ool|tx)(<[^`;]*>)?`|\bsql: (Pool|SQL|TransactionSQL)\b/.test(text)) native.push(path);
  }
  expect(native.toSorted()).toEqual(Object.keys(NATIVE).toSorted());
});
