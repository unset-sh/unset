// `sql.unsafe` sends text as written, with no parameter binding, so
// only the role password sync, the tests' own database
// setup and packages/db may call it.
// packages/db `compile` sends the text Drizzle builds (`toSQL()`) with its values as an array, which Bun binds as `$1`, `$2`
// so no value reaches the text. Every other query is a tagged template, which binds
// each value as a parameter.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { join, resolve } from "node:path";

// roles.ts: ALTER ROLE takes no bound parameter; its one statement is built from a checked name and SCRAM verifier.
const ALLOWED = new Set(["src/libs/postgres/roles.ts", "src/libs/postgres/test-database.ts"]);

const API = resolve(import.meta.dir, "../../..");

describe("sql.unsafe", () => {
  test("appears only in the role password sync and the test database setup", async () => {
    const callers: string[] = [];
    for await (const path of new Glob("{src,scripts}/**/*.ts").scan(API)) {
      if (path.endsWith(".test.ts")) continue;
      if (/\.unsafe\s*\(/.test(await Bun.file(join(API, path)).text())) callers.push(path);
    }
    // Exactly these: a scan that found none of the known calls would find no other either.
    expect(callers.toSorted()).toEqual([...ALLOWED].toSorted());
  });
});
