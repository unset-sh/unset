import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadChatPage } from "./page.ts";

test("a missing build is a placeholder in dev and test, and stops the start in production", () => {
  const empty = mkdtempSync(join(tmpdir(), "chat-page-"));
  expect(loadChatPage(empty, false).html).toContain("not built");
  expect(() => loadChatPage(empty, true)).toThrow();
});

test("a build serves its document and assets, and a file of another kind stops the start", () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-page-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html>");
  writeFileSync(join(dir, "assets", "app-1a2b.js"), "export {}");
  const page = loadChatPage(dir, true);
  expect(page.files.get("/assets/app-1a2b.js")?.type).toBe("text/javascript; charset=utf-8");
  writeFileSync(join(dir, "assets", "notes.txt"), "x");
  expect(() => loadChatPage(dir, true)).toThrow("notes.txt");
});
