// The shadcn-svelte copies here and ../../utils.ts are brand's gallery files, byte for byte once source.json's import
// rewrites are undone, and nothing sits in this folder that brand does not have. A component changes by copying the
// gallery's file again, never by editing it here; brand styles it through CSS. Web pins the same gallery by hash
// (apps/web/src/lib/components/ui/source.json); this app reads the workspace's brand directly, so it fails as soon as
// brand moves on.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(import.meta.dir, "..", "..", "..", "..");
const source = JSON.parse(readFileSync(join(import.meta.dir, "source.json"), "utf8")) as {
  source: string;
  rewrites: Record<string, string>;
  files: Record<string, string>;
};
const GALLERY = join(APP, "..", "..", source.source);

const undo = (text: string) =>
  Object.entries(source.rewrites).reduce((out, [from, to]) => out.replaceAll(to, from), text);

test("each copy is brand's gallery file", () => {
  const here = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(svelte|ts|md)$/.test(file) && !file.startsWith("source."))
    .map((file) => relative(APP, join(import.meta.dir, file)));
  expect(here.length).toBeGreaterThan(0);
  for (const path of [...here, "src/lib/utils.ts"]) {
    const [copy, from] = Object.entries(source.files).find(([prefix]) => path.startsWith(prefix)) ?? [];
    expect(copy, path).toBeDefined();
    const upstream = join(GALLERY, `${from}${path.slice(copy?.length)}`);
    expect(undo(readFileSync(join(APP, path), "utf8")), path).toBe(readFileSync(upstream, "utf8"));
  }
});
