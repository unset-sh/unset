import { expect, test } from "bun:test";
import type { PluginRunner } from "../../domains/plugins/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { createPluginCatalog } from "./catalog.ts";

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });

test("listings share one manifest read per image, and an unreadable one is not read again at once", async () => {
  let reads = 0;
  const runner: PluginRunner = {
    run: async () => ({ ok: false, error: "unavailable" }),
    file: async () => {
      reads += 1;
      await Bun.sleep(10);
      return null;
    },
  };
  const catalog = createPluginCatalog(runner, ["image"], log);
  expect(await Promise.all([catalog.list(), catalog.list()])).toEqual([[], []]);
  expect(await catalog.list()).toEqual([]);
  expect(reads).toBe(1);
});
