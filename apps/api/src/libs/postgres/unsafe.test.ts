// `sql.unsafe` sends text as written, with no parameter binding, so
// only packages/db may call it: its migration runner, which runs reviewed files, its role password sync, its test
// databases and `compile`.
// packages/db `compile` sends the text Drizzle builds (`toSQL()`) with its values as an array, which Bun binds as `$1`, `$2`
// so no value reaches the text. Every other query is a tagged template, which binds
// each value as a parameter.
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
    expect(await callersIn("apps/api")).toEqual([]);
  });

  test("is found where it is allowed, so the same scan would find it here", async () => {
    expect((await callersIn("packages/db")).toSorted()).toEqual(["src/db.ts", "src/roles.ts", "src/test-database.ts"]);
  });
});
