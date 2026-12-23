// One number, held in three places: SearXNG's plugin, the API and web.
import { expect, test } from "bun:test";

const heldIn = async (path: string, named: RegExp) =>
  Number(named.exec(await Bun.file(new URL(path, import.meta.url)).text())?.[1]);

test("SearXNG, the API and web hold a search to the same number of engines", async () => {
  const plugin = await heldIn("extension/unset_engine_limit.py", /^MAX_ENGINES = (\d+)$/m);
  expect(plugin).toBeGreaterThan(0);
  expect(await heldIn("../../../apps/api/src/modules/search/contracts.ts", /MAX_ENGINES_ASKED = (\d+);/)).toBe(plugin);
  expect(await heldIn("../../../apps/web/src/lib/search.ts", /MAX_SEARCH_SOURCES = (\d+);/)).toBe(plugin);
});
