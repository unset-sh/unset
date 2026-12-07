// The no-script popover is brand's (packages/brand/site/gallery/src/lib/components/native-popover), copied here so web
// and chat import it like the shadcn-svelte components. The copy stays brand's bytes, with the one import rewrite.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

const REPO = join(import.meta.dirname, "..", "..", "..", "..", "..", "..");

test("the_copy_is_brands_file_with_the_utils_import_rewritten", () => {
  const brand = readFileSync(
    join(REPO, "packages/brand/site/gallery/src/lib/components/native-popover/native-popover.svelte"),
    "utf8",
  );
  const copy = readFileSync(join(import.meta.dirname, "native-popover.svelte"), "utf8");
  expect(copy.replaceAll("#lib/utils.js", "$lib/utils.js")).toBe(brand);
});
