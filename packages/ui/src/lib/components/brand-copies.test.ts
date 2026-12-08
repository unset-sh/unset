// The no-script components are brand's (packages/brand/site/gallery/src/lib/components), copied here so web and chat
// import them like the shadcn-svelte components. Each copy stays brand's bytes, with the `#lib/` import rewrite.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

const GALLERY = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "brand",
  "site",
  "gallery",
  "src",
  "lib",
  "components",
);
const COPIES = [
  "native-popover/native-popover.svelte",
  "native-checkbox/native-checkbox.svelte",
  "native-radio-group/native-radio-group.svelte",
  "native-radio-group/native-radio-group-item.svelte",
  "native-radio-group/context.ts",
];

test.each(COPIES)("%s_is_brands_file_with_the_lib_imports_rewritten", (path) => {
  const brand = readFileSync(join(GALLERY, path), "utf8");
  const copy = readFileSync(join(import.meta.dirname, path), "utf8");
  expect(copy.replaceAll("#lib/", "$lib/")).toBe(brand);
});
