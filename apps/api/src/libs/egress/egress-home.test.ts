// The global `fetch` reaches any address, so only the egress guard calls it; everything else is
// handed the guard's fetch (libraryFetch, guardedFetch). dependency-cruiser keeps the network built-ins here too.
import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";

const apiRoot = resolve(import.meta.dir, "../../..");

const callsFetch = (source: string) => /(^|[^.\w])fetch\s*\(|globalThis\.fetch|Bun\.fetch/.test(source);

describe("global fetch", () => {
  test("is called only inside the egress guard", async () => {
    const callers: string[] = [];
    for await (const path of new Bun.Glob("{src,scripts}/**/*.ts").scan(apiRoot)) {
      if (path.endsWith(".test.ts") || path.endsWith(".check.ts")) continue;
      if (callsFetch(await Bun.file(join(apiRoot, path)).text())) callers.push(path);
    }
    // The guard's own call is the known one: a scan that misses it would miss any other.
    expect(callers.filter((path) => path.startsWith("src/libs/egress/"))).not.toEqual([]);
    expect(callers.filter((path) => !path.startsWith("src/libs/egress/"))).toEqual([]);
  });

  test.each(["await fetch(url)", "globalThis.fetch(url)", "Bun.fetch(url)"])("%s is found", (source) => {
    expect(callsFetch(source)).toBe(true);
  });

  test("a fetch handed in is not the global one", () => {
    expect(callsFetch("await options.fetch(url)")).toBe(false);
  });
});
