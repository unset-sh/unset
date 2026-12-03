import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadChatPage } from "./page.ts";

const WEB = "https://unset.sh";

test("a missing build is a placeholder in dev and test, and stops the start in production", () => {
  const empty = mkdtempSync(join(tmpdir(), "chat-page-"));
  expect(loadChatPage(empty, false, WEB).html).toContain("not built");
  expect(() => loadChatPage(empty, true, WEB)).toThrow();
});

test("a build serves its document and assets, and a file of another kind stops the start", () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-page-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), '<!doctype html><meta name="unset-web-origin" content="__WEB_ORIGIN__">');
  writeFileSync(join(dir, "assets", "app-1a2b.js"), "export {}");
  const page = loadChatPage(dir, true, WEB);
  expect(page.html).toContain(`content="${WEB}"`);
  expect(page.files.get("/assets/app-1a2b.js")?.type).toBe("text/javascript; charset=utf-8");
  writeFileSync(join(dir, "assets", "unset-favicon-1a2b.svg"), "<svg/>");
  expect(loadChatPage(dir, true, WEB).files.get("/assets/unset-favicon-1a2b.svg")?.type).toBe("image/svg+xml");
  writeFileSync(join(dir, "assets", "notes.txt"), "x");
  expect(() => loadChatPage(dir, true, WEB)).toThrow("notes.txt");
});
