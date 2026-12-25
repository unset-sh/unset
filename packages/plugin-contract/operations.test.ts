import { expect, test } from "bun:test";
import { join } from "node:path";
import { sh } from "@unset-sh/lexicons";
import { consentOf, GRANTS, grantOf, isEvent, isOperation, isOutput, OPERATION_NAMES, parseInput } from "./index.ts";
import { OPERATIONS } from "./operations.ts";

const PREFIX = "sh.unset.plugin.";
const LEXICONS = join(import.meta.dirname, "../lexicons/lexicons/sh/unset/plugin");

type Lexicon = { readonly id: string; readonly defs: { readonly main: { readonly type: string } } };
type Payload = { readonly schema: unknown };
type Generated = {
  readonly $params: unknown;
  readonly $input: Payload;
  readonly $output: Payload;
  readonly main: unknown;
};

/** What the generated code of a lexicon says a plugin gives and gets, or null for one that is no call or event. */
const schemasOf = ({ id, defs }: Lexicon) => {
  const lexicon = id
    .slice(PREFIX.length)
    .split(".")
    .reduce<unknown>((at, name) => (at as Record<string, unknown>)[name], sh.unset.plugin) as Generated;
  if (id.startsWith(`${PREFIX}event.`)) return defs.main.type === "object" ? { input: lexicon.main } : null;
  if (defs.main.type === "query") return { input: lexicon.$params, output: lexicon.$output.schema };
  if (defs.main.type === "procedure") return { input: lexicon.$input.schema, output: lexicon.$output.schema };
  return null;
};

test("every call and event with a lexicon is offered with that lexicon's schemas, and nothing else is", async () => {
  const offered: string[] = [];
  const others: string[] = [];
  for await (const file of new Bun.Glob("**/*.json").scan(LEXICONS)) {
    const lexicon = (await Bun.file(join(LEXICONS, file)).json()) as Lexicon;
    const schemas = schemasOf(lexicon);
    if (schemas === null) {
      others.push(lexicon.id);
      continue;
    }
    offered.push(lexicon.id);
    const row: { input?: unknown; output?: unknown } | undefined = isOperation(lexicon.id)
      ? OPERATIONS[lexicon.id]
      : undefined;
    expect(row, lexicon.id).toBeDefined();
    expect(row?.input, lexicon.id).toBe(schemas.input);
    expect(row?.output, lexicon.id).toBe(schemas.output);
    expect(isEvent(lexicon.id), lexicon.id).toBe(lexicon.id.startsWith(`${PREFIX}event.`));
  }
  expect(offered.toSorted()).toEqual(OPERATION_NAMES.toSorted());
  // What a plugin is and what it stored: a member grants neither.
  expect(others.toSorted()).toEqual([`${PREFIX}manifest`, `${PREFIX}value`]);
});

test("each operation needs a grant of its own, named after it in snake case", () => {
  const named = OPERATION_NAMES.map((name) =>
    name
      .slice(PREFIX.length)
      .replaceAll(".", "_")
      .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
  );
  expect(OPERATION_NAMES.map((name): string => grantOf(name))).toEqual(named);
  expect([...GRANTS] as string[]).toEqual(named.toSorted());
  expect(new Set(named).size).toBe(named.length);
});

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
