// The lexicon copies still match what source.json records (org rule: a copy of another repository's files needs a
// pin and a check that it still matches). Moved from apps/server/scripts/lexicon-copies.test.ts. A copy is refreshed
// by copying the files at a new lexicons commit, updating source.json, then `bun run generate` (README.md).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dirname, "..");
const source = JSON.parse(readFileSync(join(root, "source.json"), "utf8")) as {
  repository: string;
  commit: string;
  files: Record<string, { sourcePath: string; sha256: string }>;
};

describe("the lexicon copies", () => {
  test("name the lexicons repository at a full commit", () => {
    expect(source.repository).toBe("https://github.com/unset-sh/lexicons");
    expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  test("keep the NSID layout, lexicons/sh/unset/<name>.json", () => {
    for (const [file, entry] of Object.entries(source.files)) {
      if (!file.endsWith(".json")) continue;
      const { id } = JSON.parse(readFileSync(join(root, file), "utf8")) as { id: string };
      expect(file).toBe(`lexicons/${id.replaceAll(".", "/")}.json`);
      expect(entry.sourcePath).toBe(file);
    }
  });

  test("every file matches its recorded hash, and every file is recorded", () => {
    const dir = join(root, "lexicons");
    const present = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)));
    expect(present.sort()).toEqual(Object.keys(source.files).sort());
    for (const [file, entry] of Object.entries(source.files)) {
      expect(
        createHash("sha256")
          .update(readFileSync(join(root, file)))
          .digest("hex"),
      ).toBe(entry.sha256);
    }
  });
});
