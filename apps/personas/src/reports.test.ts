import { expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BugReport, digestOf, recordBug, writeDigest } from "./reports.ts";

const bug = (persona: string, path: string, title: string): BugReport => ({
  at: "2026-12-15T10:00:00.000Z",
  persona,
  source: "persona",
  path,
  title,
  whatHappened: "It broke.",
  expected: "It works.",
  steps: ["1. open /home", "2. click Follow"],
  screenshot: null,
});

test("the digest groups by page and counts the same title from several personas once", () => {
  const digest = digestOf("2026-12-15", [
    bug("maya", "/home", "Follow does nothing"),
    bug("kenji", "/home", "follow does nothing"),
    bug("maya", "/settings", "Save lost my bio"),
  ]);
  expect(digest).toContain("3 reports on 2 pages");
  expect(digest).toContain("**Follow does nothing** (maya, kenji, 2 times, persona)");
  expect(digest.indexOf("## /home")).toBeLessThan(digest.indexOf("## /settings"));
});

test("recorded bugs reach the day's digest file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  await recordBug(dir, bug("amara", "/communities", "Join button unnamed"));
  const path = await writeDigest(dir, "2026-12-15");
  expect(await readFile(path, "utf8")).toContain("Join button unnamed");
});
