// The hour's limit on what a plugin adds to a member's bookmarks: a save nobody counted is refused, not let through.
import { expect, test } from "bun:test";
import { isTidString } from "@unset-sh/lexicons";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { recordKeyAt } from "../libs/atproto/pds/space-repo.ts";
import { bookmarkKey, pluginBookmarkLimit } from "./plugin-bookmarks.ts";

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const logged: string[] = [];
const note = (event: string) => void logged.push(event);
const log: Logger = { info: note, warn: note, error: note, logError: () => undefined };

test("a plugin's save is within or over the hour's limit as the count says", async () => {
  expect(await pluginBookmarkLimit(log, () => Promise.resolve(true))(ADA, "hello")).toBe("within");
  expect(await pluginBookmarkLimit(log, () => Promise.resolve(false))(ADA, "hello")).toBe("over");
});

test("without Valkey, or while it is down, a plugin's save is refused as unavailable", async () => {
  expect(await pluginBookmarkLimit(log, undefined)(ADA, "hello")).toBe("unavailable");
  const down = pluginBookmarkLimit(log, () => Promise.reject(new Error("connection closed")));
  expect(await down(ADA, "hello")).toBe("unavailable");
  expect(logged).toEqual(["plugin.bookmark_uncounted"]);
});

test("a plugin's bookmark has one key for one call, a TID of the second it was made, and another for any other", () => {
  const cause = { id: "event/a", at: Date.UTC(2026, 11, 23, 8, 0, 0, 250) };
  const key = bookmarkKey(ADA, "hello", "https://example.com/a", cause);
  expect(bookmarkKey(ADA, "hello", "https://example.com/a", { ...cause })).toBe(key);
  expect(isTidString(key)).toBe(true);
  // TIDs sort by their time.
  const second = Math.floor(cause.at / 1000) * 1_000_000;
  const [from, until] = [recordKeyAt(second, 0), recordKeyAt(second + 1_000_000, 0)];
  for (let n = 0; n < 200; n++) {
    const other = bookmarkKey(ADA, "hello", `https://example.com/${n}`, cause);
    expect(isTidString(other)).toBe(true);
    expect(other >= from && other < until).toBe(true);
  }
  const others = [
    bookmarkKey("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, "hello", "https://example.com/a", cause),
    bookmarkKey(ADA, "notes", "https://example.com/a", cause),
    bookmarkKey(ADA, "hello", "https://example.com/b", cause),
    bookmarkKey(ADA, "hello", "https://example.com/a", { ...cause, id: "event/b" }),
  ];
  expect(new Set([key, ...others]).size).toBe(5);
});
