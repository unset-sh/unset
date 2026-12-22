// `sql.unsafe` sends text as written, with no parameter binding, so
// only packages/db may call it: its migration runner, which runs reviewed files, its role password sync, its test
// databases and `compile`.
// packages/db `compile` sends the text Drizzle builds (`toSQL()`) with its values as an array, which Bun binds as `$1`, `$2`
// so no value reaches the text. Every other query is a tagged template, which binds
// each value as a parameter.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

describe("sql.unsafe", () => {
  test("appears in no API source", async () => {
    const offenders: string[] = [];
    for await (const path of new Glob("{src,scripts}/**/*.ts").scan(".")) {
      if (path.endsWith(".test.ts")) continue;
      if (/\.unsafe\s*\(/.test(await Bun.file(path).text())) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});
