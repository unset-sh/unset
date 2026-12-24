import { expect, test } from "bun:test";
import { consentOf, grantOf, isEvent, isOperation, isOutput, OPERATION_NAMES, parseInput } from "./index.ts";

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
  for (const text of ["", "One\ntwo", "One\r\ntwo", "a\tb"])
    expect(parseInput("sh.unset.plugin.notify", { text })).toBeNull();
});

test("every call answers a JSON object, an empty one when it has nothing to say, and an event answers nothing", () => {
  for (const operation of OPERATION_NAMES.filter((name) => !isEvent(name)))
    for (const wrong of [undefined, null, [], "done", 1]) expect(isOutput(operation, wrong)).toBe(false);
  for (const operation of ["notify", "storage.write", "bookmark.add"] as const)
    expect(isOutput(`sh.unset.plugin.${operation}`, {})).toBe(true);
  expect(isOutput("sh.unset.plugin.storage.read", {})).toBe(false);
  expect(isOutput("sh.unset.plugin.event.profileChanged", {})).toBe(false);
});

test("an event is granted like an operation, and is no call", () => {
  expect(isEvent("sh.unset.plugin.event.profileChanged")).toBe(true);
  expect(isEvent("sh.unset.plugin.notify")).toBe(false);
  expect(isOperation("sh.unset.plugin.event.profileChanged")).toBe(true);
  expect(consentOf("sh.unset.plugin.event.profileChanged")).toBe("Run when you change your profile");
});

test("a plugin saves a record, a page or card some may read, or a link, and has no other bookmark operation", () => {
  const ADD = "sh.unset.plugin.bookmark.add";
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  expect(consentOf(ADD)).toBe("Save things to your bookmarks");
  for (const subject of [
    `at://${did}/app.bsky.feed.post/3l2b`,
    `at:space/${did}/sh.unset.space.friends/self/${did}/sh.unset.card/a`,
    "https://example.com/a?b=c",
  ] as const)
    expect(parseInput(ADD, { subject })).toEqual({ subject });
  for (const bad of [
    {},
    { href: "list" },
    { subject: "list" },
    { subject: "javascript:x()" },
    { subject: "at://alice.test/app.bsky.feed.post/3l2b" },
    { subject: `https://example.com/${"a".repeat(2048)}` },
  ])
    expect(parseInput(ADD, bad)).toBeNull();
  expect(isOperation("sh.unset.plugin.bookmark.list")).toBe(false);
  expect(isOperation("sh.unset.plugin.bookmark.remove")).toBe(false);
});
