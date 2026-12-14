import { expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BugReport, digestOf, recordBug, recordThought, writeDigest } from "./reports.ts";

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

test("ideas, wishes, questions and pain points reach the digest under their own headings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  const at = "2026-12-15T10:00:00.000Z";
  await recordThought(dir, { at, persona: "maya", kind: "feature_request", path: "/me", text: "Let me pin a card." });
  await recordThought(dir, { at, persona: "kenji", kind: "pain_point", path: "/home", text: "Too many taps to post." });
  const digest = await readFile(await writeDigest(dir, "2026-12-15"), "utf8");
  expect(digest).toContain("## Features they asked for");
  expect(digest).toContain("- Let me pin a card. (maya, /me)");
  expect(digest).toContain("## Pain points");
  expect(digest.indexOf("Nothing was reported")).toBe(-1);
});
