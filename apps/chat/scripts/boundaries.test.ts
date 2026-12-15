// .dependency-cruiser.cjs refuses what it says: the fixture in scripts/boundary-fixtures/ (laid out as this app's root)
// breaks each rule, and the allowed import breaks none.
import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { cruise, type ICruiseOptions, type ICruiseResult, type IFlattenedRuleSet } from "dependency-cruiser";

const config = createRequire(import.meta.url)("../.dependency-cruiser.cjs") as {
  options: ICruiseOptions;
  forbidden: NonNullable<IFlattenedRuleSet["forbidden"]>;
};

test("the fixture breaks each rule and the allowed import breaks none", async () => {
  const { output } = await cruise(["src"], {
    ...config.options,
    exclude: {},
    baseDir: resolve(import.meta.dir, "boundary-fixtures"),
    validate: true,
    ruleSet: { forbidden: config.forbidden },
  });
  const found = new Map<string, string[]>();
  for (const v of (output as ICruiseResult).summary.violations)
    found.set(v.from, [...(found.get(v.from) ?? []), v.rule.name]);
  expect(found.get("src/domain/helper.ts")?.sort()).toEqual([
    "domain-framework-free",
    "domain-framework-free",
    "domain-framework-free",
    "matrix-sdk-only-in-matrix",
  ]);
  expect(found.get("src/matrix/client.ts")).toBeUndefined();
  expect(found.get("src/cycle/value-first.ts")).toContain("no-circular");
  expect(found.get("src/cycle/type-first.ts")).toBeUndefined();
  expect(found.get("src/cycle/type-second.ts")).toBeUndefined();
});
