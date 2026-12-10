// The notice limit against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import { createNoticeLimit } from "./plugin-notices.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-notices.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

test("notices count when sent, per member and title, and stop at the limit", async () => {
  const spend = createNoticeLimit({ url, password, timeoutMs: 2_000 }, 3);
  const alice = `did:plc:${crypto.randomUUID()}`;
  const bob = `did:plc:${crypto.randomUUID()}`;
  const results = await Promise.all(Array.from({ length: 6 }, () => spend(alice, "Notes")));
  expect(results.filter(Boolean)).toHaveLength(3);
  expect(await spend(alice, "Notes")).toBe(false);
  expect(await spend(alice, "Other")).toBe(true);
  expect(await spend(bob, "Notes")).toBe(true);
});

test("bookmarks count apart from notices", async () => {
  const notices = createNoticeLimit({ url, password, timeoutMs: 2_000 }, 1);
  const bookmarks = createNoticeLimit({ url, password, timeoutMs: 2_000 }, 1, "plugin-bookmarks");
  const alice = `did:plc:${crypto.randomUUID()}`;
  expect(await notices(alice, "notes")).toBe(true);
  expect(await bookmarks(alice, "notes")).toBe(true);
  expect(await bookmarks(alice, "notes")).toBe(false);
});
