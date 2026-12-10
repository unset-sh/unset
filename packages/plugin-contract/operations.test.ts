import { expect, test } from "bun:test";
import { consentOf, grantOf, isEvent, isOperation, parseInput } from "./index.ts";

test("each operation is named by its lexicon and needs its own grant", () => {
  expect(isOperation("sh.unset.plugin.profile.read")).toBe(true);
  expect(isOperation("profile.read@1")).toBe(false);
  expect(isOperation("toString")).toBe(false);
  expect(grantOf("sh.unset.plugin.storage.write")).toBe("storage_write");
  expect(consentOf("sh.unset.plugin.profile.read")).toBe("Read profiles you can see, your own included");
  expect(consentOf("sh.unset.plugin.notify")).toBe("Send you notifications");
});

test("a call's input is checked against its lexicon", () => {
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  expect(parseInput("sh.unset.plugin.profile.read", {})).toEqual({});
  expect(parseInput("sh.unset.plugin.profile.read", undefined)).toEqual({});
  expect(parseInput("sh.unset.plugin.profile.read", { did })).toEqual({ did });
  expect(parseInput("sh.unset.plugin.profile.read", { did: "not a did" })).toBeNull();
  expect(parseInput("sh.unset.plugin.storage.write", { key: "k", value: { a: 1 } })).toEqual({
    key: "k",
    value: { a: 1 },
  });
  expect(parseInput("sh.unset.plugin.storage.write", { key: "k", value: "text" })).toBeNull();
  expect(parseInput("sh.unset.plugin.storage.read", { key: "feed:at.cursor_1-2" })).toEqual({
    key: "feed:at.cursor_1-2",
  });
  expect(parseInput("sh.unset.plugin.storage.read", { key: "a b" })).toBeNull();
  expect(parseInput("sh.unset.plugin.storage.read", { key: "" })).toBeNull();
  expect(parseInput("sh.unset.plugin.storage.write", { key: "../x", value: {} })).toBeNull();
  expect(parseInput("sh.unset.plugin.notify", { text: "x".repeat(141) })).toBeNull();
  const notice = { text: "due", topic: "Reminders", href: "due?list=7&tab=a%20b", dedupeKey: "due:7" };
  expect(parseInput("sh.unset.plugin.notify", notice)).toEqual(notice);
  for (const bad of [{ href: "javascript:x()" }, { href: "a b" }, { dedupeKey: "" }, { topic: "a\tb" }])
    expect(parseInput("sh.unset.plugin.notify", { text: "x", ...bad })).toBeNull();
});

test("an event is granted like an operation, and is no call", () => {
  expect(isEvent("sh.unset.plugin.event.hourly")).toBe(true);
  expect(isEvent("sh.unset.plugin.notify")).toBe(false);
  expect(isOperation("sh.unset.plugin.event.hourly")).toBe(true);
  expect(consentOf("sh.unset.plugin.event.hourly")).toBe("Run on its own about once an hour, while you're away");
});
