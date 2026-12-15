// .dependency-cruiser.cjs refuses what it says it refuses: each fixture in scripts/boundary-fixtures/ (laid out as if
// it were this app's root) breaks the rule named here, and the backend client's own import breaks none. A rule whose
// path stops matching (Bun's install layout moved, a home was widened) fails here instead of passing everything.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { cruise, type ICruiseOptions, type ICruiseResult, type IFlattenedRuleSet } from "dependency-cruiser";
import { describe, expect, test } from "vitest";

const config = createRequire(import.meta.url)("../.dependency-cruiser.cjs") as {
  options: ICruiseOptions;
  forbidden: NonNullable<IFlattenedRuleSet["forbidden"]>;
};
const fixtures = resolve(import.meta.dirname, "boundary-fixtures");

async function violations(): Promise<Map<string, string[]>> {
  const { tsConfig: _, exclude: __, ...options } = config.options;
  const { output } = await cruise(["src"], {
    ...options,
    baseDir: fixtures,
    validate: true,
    ruleSet: { forbidden: config.forbidden },
  });
  const byFile = new Map<string, string[]>();
  for (const v of (output as ICruiseResult).summary.violations) {
    byFile.set(v.from, [...(byFile.get(v.from) ?? []), v.rule.name]);
  }
  return byFile;
}

describe("dependency-cruiser rules", () => {
  test("each fixture breaks its rule, and the backend client's import breaks none", async () => {
    const found = await violations();
    expect(found.get("src/routes/demo/+page.svelte")).toContain("sdk-home:@elysia/[^/]+");
    expect(found.get("src/lib/demo.ts")).toContain("sdk-home:elysia");
    expect(found.get("src/lib/app-type.ts")).toContain("sdk-home:@unset-sh/api");
    expect(found.get("src/lib/components/text-card/crepe.ts")).toContain("sdk-home:@milkdown/[^/]+");
    expect(found.get("src/lib/server/shared-store.ts")).toContain("bun-home");
    expect(found.get("src/lib/server/backend/client.ts")).toBeUndefined();
    expect(found.get("src/lib/server/backend/runtime.ts")).toEqual(["api-type-only"]);
    expect(found.get("src/cycle/value-first.ts")).toContain("no-circular");
    expect(found.get("src/cycle/type-first.ts")).toBeUndefined();
    expect(found.get("src/cycle/type-second.ts")).toBeUndefined();
  });
});
