import { expect, test } from "bun:test";
import { availableOf, composerOf, unreadChats } from "./conversations.ts";

test("nothing is sent before both people have joined", () => {
  expect(composerOf({ mine: "invite", other: "join", encryptionOn: true })).toBe("request");
  expect(composerOf({ mine: "join", other: "invite", encryptionOn: true })).toBe("waiting");
  expect(composerOf({ mine: "join", other: "out", encryptionOn: true })).toBe("they_left");
  expect(composerOf({ mine: "join", other: "join", encryptionOn: false })).toBe("waiting_for_encryption");
  expect(composerOf({ mine: "join", other: "join", encryptionOn: true })).toBe("on");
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
