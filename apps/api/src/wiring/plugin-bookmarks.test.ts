// The hour's limit on what a plugin adds to a member's bookmarks: a save nobody counted is refused, not let through.
import { expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { pluginBookmarkLimit } from "./plugin-bookmarks.ts";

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
