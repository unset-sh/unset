import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockedAddress, listsFrom, type SafetyLists, termHits } from "../../shared/text-safety/lists.ts";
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

  test("takes a file put in its place, of the same size and source", async () => {
    const dir = scratch();
    const [path, next] = [join(dir, "list.json"), join(dir, "next.json")];
    writeFileSync(path, JSON.stringify({ source: "one", terms: ["first"] }));
    const watched = await watchListFile(path, log, 60_000);
    try {
      writeFileSync(next, JSON.stringify({ source: "one", terms: ["other"] }));
      renameSync(next, path);
      await watched.reload();
      expect(termHits(watched.current(), ["first"])).toBe(0);
      expect(termHits(watched.current(), ["other"])).toBe(1);
    } finally {
      watched.stop();
    }
  });

  /** A file whose reads are answered by hand, in any order. */
  const slowFile = () => {
    const named = (source: string) => listsFrom({ source, terms: [source] }) as SafetyLists;
    const reads: PromiseWithResolvers<SafetyLists>[] = [];
    const load = () => {
      if (reads.push(Promise.withResolvers()) === 1) reads[0]?.resolve(named("start"));
      return (reads.at(-1) as PromiseWithResolvers<SafetyLists>).promise;
    };
    return { load, reads, answer: (read: number, source: string) => reads[read]?.resolve(named(source)) };
  };

  test("a read that is late does not replace a newer list", async () => {
    const { load, reads, answer } = slowFile();
    const watched = await watchListFile("list.json", log, 60_000, load);
    try {
      const [first, second] = [watched.reload(), watched.reload()];
      // Were there a second read by now, it would be the newer one, and answered first.
      answer(2, "newer");
      answer(1, reads.length === 3 ? "older" : "newer");
      await Promise.all([first, second]);
      expect(watched.current().source).toBe("newer");
      expect(reads).toHaveLength(2);
      const third = watched.reload();
      answer(2, "newest");
      await third;
      expect(watched.current().source).toBe("newest");
    } finally {
      watched.stop();
    }
  });

  test("reads on its interval until it is stopped, and a read under way then changes nothing", async () => {
    const { load, reads, answer } = slowFile();
    const watched = await watchListFile("list.json", log, 5, load);
    try {
      while (reads.length < 2) await Bun.sleep(1);
      const reading = watched.reload();
      watched.stop();
      answer(1, "late");
      await reading;
      expect(watched.current().source).toBe("start");
      await watched.reload();
      await Bun.sleep(30);
      expect(reads).toHaveLength(2);
    } finally {
      watched.stop();
    }
  });
});
