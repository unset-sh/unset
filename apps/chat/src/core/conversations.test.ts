import { expect, test } from "bun:test";
import { availableOf, composerOf, unreadChats } from "./conversations.ts";

test("nothing is sent before both people have joined, or while the other's key changed unaccepted", () => {
  const facts = { encryptionOn: true, keyChanged: false };
  expect(composerOf({ ...facts, mine: "invite", other: "join" })).toBe("request");
  expect(composerOf({ ...facts, mine: "join", other: "invite" })).toBe("waiting");
  expect(composerOf({ ...facts, mine: "join", other: "out" })).toBe("they_left");
  expect(composerOf({ ...facts, mine: "join", other: "join", encryptionOn: false })).toBe("waiting_for_encryption");
  expect(composerOf({ ...facts, mine: "join", other: "join", keyChanged: true })).toBe("key_changed");
  expect(composerOf({ ...facts, mine: "join", other: "join" })).toBe("on");
});

test("only an invite-only, two-person Megolm room is a conversation", () => {
  const ok = { joinRule: "invite", people: 2, algorithm: "m.megolm.v1.aes-sha2" };
  expect(availableOf(ok)).toBe(true);
  expect(availableOf({ ...ok, joinRule: "public" })).toBe(false);
  expect(availableOf({ ...ok, joinRule: undefined })).toBe(false);
  expect(availableOf({ ...ok, people: 3 })).toBe(false);
  expect(availableOf({ ...ok, algorithm: undefined })).toBe(false);
});

test("the icon counts conversations with new messages and requests", () => {
  const c = { id: "!a", with: "@b:unset.cc", request: false, unread: 0, lastActiveAt: 0 } as const;
  expect(unreadChats([c, { ...c, unread: 3 }, { ...c, request: true }] as never)).toBe(2);
});
