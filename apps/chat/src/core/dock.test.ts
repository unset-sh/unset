import { expect, test } from "bun:test";
import { shellMessage, webOriginOf } from "./dock.ts";

const WEB = "https://unset.sh";
const parent = {} as MessageEventSource;
const event = (data: unknown, origin = WEB, source: MessageEventSource | null = parent) =>
  ({ data, origin, source }) as MessageEvent;

test("the box takes the shell's messages only from its parent at WEB_ORIGIN", () => {
  const menu = { type: "unset.dock.menu", open: true };
  expect(shellMessage(event(menu), parent, WEB)).toEqual({ kind: "menu", open: true });
  expect(shellMessage(event(menu, "https://evil.example"), parent, WEB)).toBeNull();
  expect(shellMessage(event(menu, WEB, {} as MessageEventSource), parent, WEB)).toBeNull();
  expect(shellMessage(event(menu, WEB, null), parent, WEB)).toBeNull();
});

test("each message is read in its one shape", () => {
  const read = (data: unknown) => shellMessage(event(data), parent, WEB);
  expect(read({ type: "unset.dock.open", did: "did:plc:abc" })).toEqual({ kind: "open", did: "did:plc:abc" });
  expect(read({ type: "unset.dock.open", did: "javascript:1" })).toBeNull();
  expect(read({ type: "unset.dock.shown", shown: true })).toEqual({ kind: "shown", shown: true });
  expect(read({ type: "unset.dock.shown", shown: "yes" })).toBeNull();
  expect(read({ type: "unset.dock.theme", theme: "dark" })).toEqual({ kind: "theme", theme: "dark" });
  expect(read({ type: "unset.dock.theme", theme: "pink" })).toBeNull();
  expect(read({ type: "unset.dock.log_out" })).toEqual({ kind: "log_out" });
  expect(read({ type: "unset.dock.menu", open: false })).toEqual({ kind: "menu", open: false });
  expect(read({ type: "unset.dock.menu" })).toBeNull();
  expect(read({ type: "unset.dock.list" })).toBeNull();
  expect(read("unset.dock.menu")).toBeNull();
});

test("WEB_ORIGIN is taken from the door's meta only when it is an origin", () => {
  expect(webOriginOf(WEB)).toBe(WEB);
  expect(webOriginOf("__WEB_ORIGIN__")).toBeNull();
  expect(webOriginOf("https://unset.sh/path")).toBeNull();
  expect(webOriginOf(null)).toBeNull();
});
