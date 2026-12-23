// .dependency-cruiser.cjs refuses what it says it refuses: each fixture in scripts/boundary-fixtures/ (laid out as if
// it were this app's root) breaks the rule named here, and the one allowed file breaks none. A rule whose path stops
// matching (Bun's install layout moved, a home was widened) fails here instead of passing everything silently.
import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { cruise, type ICruiseOptions, type ICruiseResult, type IFlattenedRuleSet } from "dependency-cruiser";

const config = createRequire(import.meta.url)("../.dependency-cruiser.cjs") as {
  options: ICruiseOptions;
  forbidden: NonNullable<IFlattenedRuleSet["forbidden"]>;
};
const fixtures = resolve(import.meta.dir, "boundary-fixtures");

async function violations(): Promise<Map<string, string[]>> {
  const { output } = await cruise(["src"], {
    ...config.options,
    exclude: {},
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
  test("each fixture breaks its rule, and the allowed import breaks none", async () => {
    const found = await violations();
    expect(found.get("src/modules/demo/service.ts")).toContain("sdk-home:elysia");
    expect(found.get("src/shared/http/helpers.ts")).toContain("sdk-home:elysia");
    expect(found.get("src/modules/demo/index.ts")).toContain("sdk-home:@elysia/[^/]+");
    expect(found.get("src/libs/demo/db.ts")).toContain("sdk-home:drizzle-orm");
    expect(found.get("src/libs/demo/files.ts")).toContain("bun-home");
    // Not listed by the server, so Bun's isolated install cannot resolve it either; listed, its home rule refuses it.
    expect(found.get("src/libs/openfga/client.ts")?.some((rule) => /openfga|unresolvable/.test(rule))).toBe(true);
    expect(found.get("src/domains/demo/vendor.ts")).toEqual(["outside-libraries-in-libs"]);
    expect(found.get("src/domains/demo/tool.ts")).toEqual(["outside-libraries-in-libs"]);
    expect(found.get("src/domains/demo/tool.test.ts")).toBeUndefined();
    expect(found.get("src/modules/other/index.ts")).toContain("modules-meet-through-contracts");
    expect(found.get("src/modules/demo/uses-other.ts")).toBeUndefined();
    expect(found.get("src/modules/demo/model.ts")).toBeUndefined();
    expect(found.get("src/modules/demo/uses-fakes.ts")).toEqual(["fakes-in-tests"]);
    expect(found.get("src/modules/demo/uses-fakes.test.ts")).toBeUndefined();
    expect(found.get("src/modules/demo/uses-config.ts")).toEqual(["modules-through-ports"]);
    expect(found.get("src/modules/demo/uses-app-config.ts")).toEqual(["modules-through-ports"]);
    expect(found.get("src/serve.ts")).toEqual(["app-imports"]);
    expect(found.get("src/app.ts")).toEqual(["app-imports"]);
    expect(found.get("src/libs/demo/module-service.ts")).toEqual(["libs-through-contracts"]);
    expect(found.get("src/libs/demo/module-contract.ts")).toBeUndefined();
    expect(found.get("src/libs/demo/module-rules.ts")).toEqual(["libs-through-contracts"]);
    expect(found.get("src/libs/image-worker/kept.ts")).toEqual(["libs-through-contracts"]);
    expect(found.get("src/modules/demo/uses-part-value.ts")).toEqual(["contracts-are-types"]);
    expect(found.get("src/modules/demo/uses-part-both.ts")).toEqual(["contracts-are-types"]);
    expect(found.get("src/modules/demo/uses-app.ts")).toEqual(["features-below-app"]);
    expect(found.get("src/modules/demo/uses-test-app.ts")).toEqual(["features-below-app"]);
    expect(found.get("src/modules/demo/uses-test-app.test.ts")).toBeUndefined();
    expect(found.get("src/modules/image/index.ts")).toEqual(["domain-no-io"]);
    expect(found.get("src/modules/demo/uses-part.ts")).toBeUndefined();
    expect(found.get("src/modules/demo/part/index.ts")).toBeUndefined();
    expect(found.get("src/modules/demo/uses-rules.ts")).toEqual(["modules-meet-through-contracts"]);
    expect(found.get("src/modules/demo/reads-file.ts")).toEqual(["domain-no-io"]);
    expect(found.get("src/utils/uses-shared.ts")).toEqual(["utils-import-nothing"]);
    expect(found.get("src/domains/demo/reads-file.ts")).toEqual(["domain-no-io"]);
    expect(found.get("src/domains/demo/uses-adapter.ts")).toEqual(["domain-inward-only"]);
    expect(found.get("src/libs/demo/dials.ts")).toEqual(["egress-home"]);
    expect(found.get("src/libs/egress/dials.ts")).toBeUndefined();
    expect(found.get("src/shared/uses-domain.ts")).toEqual(["shared-inward-only"]);
    expect(found.get("src/shared/uses-wiring.ts")?.sort()).toEqual(["shared-inward-only", "wiring-from-entrypoints"]);
    expect(found.get("src/main.ts")).toBeUndefined();
    expect(found.get("src/cycle/value-first.ts")).toContain("no-circular");
    expect(found.get("src/cycle/type-first.ts")).toBeUndefined();
    expect(found.get("src/cycle/type-second.ts")).toBeUndefined();
  });

  test("profiles, pages and pictures import one another only as their rules allow", async () => {
    const found = await violations();
    expect(found.get("src/modules/page/page.ts")).toBeUndefined();
    expect(found.get("src/modules/image/upload.ts")).toBeUndefined();
    expect(found.get("src/shared/records/picture.ts")).toBeUndefined();
    expect(found.get("src/modules/profile/profile.ts")).toEqual(["modules-meet-through-contracts"]);
    expect(found.get("src/modules/page/uses-profile.ts")).toEqual(["modules-meet-through-contracts"]);
    expect(found.get("src/modules/page/uses-upload.ts")).toEqual(["modules-meet-through-contracts"]);
    expect(found.get("src/modules/image/uses-page.ts")).toEqual(["modules-meet-through-contracts"]);
  });
});
