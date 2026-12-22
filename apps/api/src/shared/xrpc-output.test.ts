import { describe, expect, test } from "bun:test";
import { lexiconCheckedCall, xrpcOutput } from "./xrpc-output.ts";

const LIST = "sh.unset.plugin.bookmark.list";
const bookmark = { key: "k".repeat(32), href: "p", createdAt: "2026-12-14T00:00:00.000Z" };

describe("an XRPC answer held to its output lexicon", () => {
  test("passes an answer the lexicon allows, unchanged", () => {
    const body = { bookmarks: [bookmark], cursor: "1" };
    expect(xrpcOutput(LIST, body)).toBe(body);
    expect(xrpcOutput("sh.unset.plugin.notify", undefined)).toBeUndefined();
  });

  test("fails a field of the wrong type, a missing required field or a value past a limit", () => {
    expect(() => xrpcOutput(LIST, { bookmarks: [{ ...bookmark, key: 7 }] })).toThrow(/output lexicon/u);
    expect(() => xrpcOutput(LIST, {})).toThrow(/output lexicon/u);
    expect(() => xrpcOutput(LIST, { bookmarks: [{ ...bookmark, createdAt: "" }] })).toThrow(/output lexicon/u);
    expect(() => xrpcOutput("sh.unset.plugin.storage.read", { key: "x".repeat(129) })).toThrow(/output lexicon/u);
  });

  test("fails a body from a method with no output, and a name that is no method", () => {
    expect(() => xrpcOutput("sh.unset.plugin.notify", { sent: true })).toThrow(/has no output/u);
    expect(() => xrpcOutput("sh.unset.plugin.event.hourly", {})).toThrow(/not an XRPC method/u);
    expect(() => xrpcOutput("app.bsky.actor.getProfile", {})).toThrow(/not an XRPC method/u);
  });

  test("checks only the successful answers of a call", async () => {
    const call = lexiconCheckedCall(async (_token: unknown, operation: unknown) =>
      operation === LIST ? { ok: true as const, value: { bookmarks: 1 } } : { ok: false as const },
    );
    expect(await call("t", "sh.unset.plugin.notify", {})).toEqual({ ok: false });
    await expect(call("t", LIST, {})).rejects.toThrow(/output lexicon/u);
  });
});
