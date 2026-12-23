// The built server runs in an image with no node_modules (Dockerfile: the build stage's `vite build` bundles every
// dependency into build/), so a bare import left in build/server fails at the first request that loads it, with a
// Bun `ResolveMessage` and no stack. A package SvelteKit leaves external is one in `dependencies`; adapter-node
// bundles `devDependencies` (@sveltejs/adapter-node 6.0.2 README, "Deploying"). With node_modules beside it (the
// repository, or a Bun that installs on demand) such an import resolves, so only the text of the build shows it.
// The runtime's own modules (`node:*`, and `bun`, which Bun provides itself) need no node_modules.
// `bun run check` builds before it tests; with no build this file fails, it never skips.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const SERVER = join(import.meta.dirname, "..", "build", "server");
const STATIC_IMPORT = /^\s*(?:(?:import|export)\b[^"'\n]*\sfrom\s*|import\s*)["']([^"']+)["'];?\s*$/;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

/** The modules `source` imports that the image does not carry. */
const bareImports = (source: string) =>
  source.split("\n").flatMap((line) => {
    const specifier = STATIC_IMPORT.exec(line)?.[1];
    return specifier !== undefined && !/^(?:\.|\/|#|node:|bun$)/.test(specifier) ? [specifier] : [];
  });

describe("the built server", () => {
  test("imports nothing from node_modules, which the image does not carry", () => {
    expect(existsSync(SERVER), "no build: run `bun run build` first").toBe(true);
    const files = sources(SERVER);
    expect(files.length).toBeGreaterThan(0);
    expect([...new Set(files.flatMap((path) => bareImports(readFileSync(path, "utf8"))))]).toEqual([]);
  });

  test("an import left bare is found, and the runtime's own modules are not", () => {
    const planted = [
      'import { a } from "left-external";',
      'export { b } from "@scope/left";',
      'import "for-effect";',
      'import fs from "node:fs";',
      'import { c } from "./chunk.js";',
    ];
    expect(bareImports(planted.join("\n"))).toEqual(["left-external", "@scope/left", "for-effect"]);
  });
});
