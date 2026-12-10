// Every confirm returns focus as focus-return.ts describes. An AlertDialog is always a confirm, so it uses focusReturn
// (ConfirmAction does) or forwards its caller's. A Dialog that closes without one must be listed below: bits-ui then
// returns focus to what had it before, which only works when the answer can't remove that control.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "../../../..");
const OPENER_STAYS = new Set([
  "src/lib/components/shell/shortcuts-dialog.svelte",
  "src/lib/components/image-library/library-picker.svelte",
  "src/lib/components/image-library/picture-viewer.svelte",
]);

const svelteFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return svelteFiles(path);
    return entry.name.endsWith(".svelte") ? [path] : [];
  });

const contentTags = (source: string, kind: "AlertDialog" | "Dialog") =>
  [...source.matchAll(new RegExp(`<${kind}\\.Content\\b(?:=>|[^>])*>`, "g"))].map((match) => match[0]);

const files = svelteFiles(join(ROOT, "src")).map((path) => ({
  path: relative(ROOT, path),
  source: readFileSync(path, "utf8"),
}));
const forwardsOrUses = (source: string) => source.includes("focusReturn") || /\bonCloseAutoFocus[,:]/.test(source);

test("every AlertDialog returns focus through focusReturn or its caller's handler", () => {
  const missing = files.filter(
    ({ source }) =>
      contentTags(source, "AlertDialog").some((tag) => !tag.includes("onCloseAutoFocus")) ||
      (contentTags(source, "AlertDialog").length > 0 && !forwardsOrUses(source)),
  );
  expect(missing.map((file) => file.path)).toEqual([]);
});

test("every Dialog decides where focus returns, unless its opener always stays", () => {
  const missing = files.filter(
    ({ path, source }) =>
      !OPENER_STAYS.has(path) && contentTags(source, "Dialog").some((tag) => !tag.includes("onCloseAutoFocus")),
  );
  expect(missing.map((file) => file.path)).toEqual([]);
  for (const path of OPENER_STAYS) expect(files.some((file) => file.path === path)).toBe(true);
});
