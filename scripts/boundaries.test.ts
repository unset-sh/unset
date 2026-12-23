import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { cruise, type ICruiseOptions, type ICruiseResult, type IFlattenedRuleSet } from "dependency-cruiser";

type Rules = NonNullable<IFlattenedRuleSet["forbidden"]>;

const load = createRequire(import.meta.url);
const sharedRules = load("../.dependency-cruiser.shared.cjs") as () => Rules;
const root = load("../.dependency-cruiser.cjs") as { options: ICruiseOptions; forbidden: Rules };
const fixtures = resolve(import.meta.dir, "boundary-fixtures");

async function violations(
  baseDir: string,
  paths: string[],
  options: ICruiseOptions,
  forbidden: Rules,
): Promise<Map<string, string[]>> {
  const { output } = await cruise(paths, { ...options, baseDir, validate: true, ruleSet: { forbidden } });
  const byFile = new Map<string, string[]>();
  for (const v of (output as ICruiseResult).summary.violations) {
    byFile.set(v.from, [...(byFile.get(v.from) ?? []), v.rule.name]);
  }
  return byFile;
}

describe("shared dependency-cruiser rules", () => {
  test("an app's cruise refuses a value cycle, another app's file and a package's file by path", async () => {
    const found = await violations(
      resolve(fixtures, "apps/one"),
      ["src"],
      { parser: "swc", doNotFollow: { path: "node_modules" } },
      sharedRules(),
    );
    expect(found.get("src/value-first.ts")).toContain("no-circular");
    expect(found.get("src/type-first.ts")).toBeUndefined();
    expect(found.get("src/type-second.ts")).toBeUndefined();
    expect(found.get("src/cross-app.ts")).toEqual(["no-other-app"]);
    expect(found.get("src/package-source.ts")).toEqual(["packages-by-name"]);
  });

  test("the root cruise refuses the same, a package or script reaching across by path, and an unlisted package edge", async () => {
    const { tsConfig: _, exclude: __, ...options } = root.options;
    const found = await violations(fixtures, ["apps", "packages", "scripts"], options, root.forbidden);
    expect(found.get("apps/one/src/value-first.ts")).toContain("no-circular");
    expect(found.get("apps/one/src/type-first.ts")).toBeUndefined();
    expect(found.get("apps/one/src/type-second.ts")).toBeUndefined();
    expect(found.get("apps/one/src/cross-app.ts")).toEqual(["no-other-app"]);
    expect(found.get("apps/one/src/package-source.ts")).toEqual(["packages-by-name"]);
    expect(found.get("packages/other/src/reach.ts")?.sort()).toEqual(["package-edges", "packages-by-name"]);
    expect(found.get("scripts/reach.ts")?.sort()).toEqual(["no-other-app", "packages-by-name"]);
    expect(found.get("scripts/env-tables.ts")).toBeUndefined();
    expect(found.get("scripts/staging-connection-budget.test.ts")).toEqual(["scripts-read-only-config"]);
    expect(found.get("packages/demo/src/index.ts")).toBeUndefined();
    expect(found.get("apps/two/src/index.ts")).toBeUndefined();
  });
});
