import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJtiStore } from "./jti.ts";

test("a jti is accepted once, across a reopen, until its envelope is long expired", () => {
  const path = join(mkdtempSync(join(tmpdir(), "jti-")), "jti");
  const now = new Date("2026-12-02T12:00:00Z");
  const exp = Math.floor(now.getTime() / 1000) + 60;
  const store = openJtiStore(path, now);
  expect(store.burn("a".repeat(22), exp)).toBe(false);
  expect(store.burn("a".repeat(22), exp)).toBe(true);
  expect(openJtiStore(path, now).burn("a".repeat(22), exp)).toBe(true);
  const later = new Date(now.getTime() + 10 * 60_000);
  openJtiStore(path, later);
  expect(readFileSync(path, "utf8")).toBe("");
});
