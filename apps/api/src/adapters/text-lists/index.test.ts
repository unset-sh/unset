import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockedAddress, termHits } from "../../domains/text-safety/lists.ts";
import { createLogger } from "../../shared/log/index.ts";
import { loadListFile, watchListFile } from "./index.ts";

const TEST_LIST = join(import.meta.dir, "test-list.json");
const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "text-lists-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const lines: string[] = [];
const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: (l) => lines.push(l) });

describe("loadListFile", () => {
  test("loads the test list", async () => {
    const lists = await loadListFile(TEST_LIST);
    expect(lists.source).toBe("unset synthetic test list");
    expect(blockedAddress(lists, ["https://blocked.unset.test/known-abuse"])).toBe(true);
    expect(termHits(lists, ["an unset synthetic abuse term"])).toBe(1);
  });

  test("refuses a missing or broken file rather than checking against nothing", async () => {
    const dir = scratch();
    await expect(loadListFile(join(dir, "missing.json"))).rejects.toThrow();
    writeFileSync(join(dir, "broken.json"), '{"source":"x","urls":"no"}');
    await expect(loadListFile(join(dir, "broken.json"))).rejects.toThrow("text safety list");
  });
});

describe("watchListFile", () => {
  test("takes a changed file, and keeps the last good lists when the file breaks", async () => {
    const path = join(scratch(), "list.json");
    writeFileSync(path, JSON.stringify({ source: "one", terms: ["first"] }));
    const watched = await watchListFile(path, log, 60_000);
    try {
      expect(watched.current().source).toBe("one");
      writeFileSync(path, JSON.stringify({ source: "two", terms: ["second"] }));
      await watched.reload();
      expect(watched.current().source).toBe("two");
      writeFileSync(path, "not json");
      await watched.reload();
      expect(watched.current().source).toBe("two");
      expect(lines.some((line) => line.includes("text_check.lists_kept"))).toBe(true);
    } finally {
      watched.stop();
    }
  });
});
