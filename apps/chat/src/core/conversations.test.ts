import { expect, test } from "bun:test";
import {
  ago,
  availableOf,
  composerOf,
  dayLabel,
  INTRO_MAX,
  initials,
  linkParts,
  shownIntro,
  unreadChats,
} from "./conversations.ts";

test("nothing is sent before both people have joined, or while the other's key changed unaccepted", () => {
  const facts = { encryptionOn: true, verifiedChanged: false, keyChanged: false, blocked: false };
  expect(composerOf({ ...facts, mine: "invite", other: "join" })).toBe("request");
  expect(composerOf({ ...facts, mine: "join", other: "invite" })).toBe("waiting");
  expect(composerOf({ ...facts, mine: "join", other: "out" })).toBe("they_left");
  expect(composerOf({ ...facts, mine: "join", other: "join", encryptionOn: false })).toBe("waiting_for_encryption");
  expect(composerOf({ ...facts, mine: "join", other: "join", keyChanged: true })).toBe("key_changed");
  // A verified person's change is the stronger hold, whatever else holds.
  expect(composerOf({ ...facts, mine: "join", other: "join", verifiedChanged: true, keyChanged: true })).toBe(
    "verified_changed",
  );
  expect(composerOf({ ...facts, mine: "join", other: "out", verifiedChanged: true })).toBe("they_left");
  expect(composerOf({ ...facts, mine: "join", other: "join" })).toBe("on");
  expect(composerOf({ ...facts, mine: "join", other: "join", blocked: true, keyChanged: true })).toBe("blocked");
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
  const c = {
    id: "!a",
    with: "@b:unset.cc",
    request: false,
    unread: 0,
    lastActiveAt: 0,
    preview: null,
    verified: false,
  } as const;
  expect(unreadChats([c, { ...c, unread: 3 }, { ...c, request: true }] as never)).toBe(2);
});

test("the menu's times read as the design draws them", () => {
  const now = new Date(2026, 11, 2, 15, 0).getTime();
  expect(ago(now - 30_000, now)).toBe("now");
  expect(ago(now - 2 * 60_000, now)).toBe("2m");
  expect(ago(now - 18 * 60_000, now)).toBe("18m");
  expect(ago(now - 3 * 3_600_000, now)).toBe("3h");
  expect(ago(new Date(2026, 11, 1, 23, 0).getTime(), now)).toBe("Yesterday");
  expect(ago(new Date(2026, 10, 20, 9, 0).getTime(), now, "en-GB")).toBe("20 Nov");
  expect(dayLabel(now - 60_000, now)).toBe("Today");
  expect(dayLabel(new Date(2026, 11, 1, 8, 0).getTime(), now)).toBe("Yesterday");
});

test("an avatar takes up to two initials", () => {
  expect(initials("Maya Chen")).toBe("MC");
  expect(initials("  robin  park  lee ")).toBe("RP");
  expect(initials("Ünset")).toBe("Ü");
  expect(initials("")).toBe("");
});

test("only http and https addresses become links, without the sentence's punctuation", () => {
  const text = (value: string) => ({ text: value, href: null });
  expect(linkParts("see https://example.com/a?b=1, then http://x.test.")).toEqual([
    text("see "),
    { text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" },
    text(", then "),
    { text: "http://x.test", href: "http://x.test/" },
    text("."),
  ]);
  for (const plain of [
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    '<a href="https://x.test">x</a> is markup',
    "ftp://x.test",
    "no links",
    "",
  ])
    expect(linkParts(plain).every((part) => part.href === null || part.href.startsWith("https://x.test"))).toBe(true);
  expect(linkParts("JavaScript:https://x.test")).toEqual([
    text("JavaScript:"),
    { text: "https://x.test", href: "https://x.test/" },
  ]);
  expect(linkParts("http://")).toEqual([text("http://")]);
});

test("an intro shows without format or control characters, its runs collapsed, at most INTRO_MAX long", () => {
  expect(shownIntro("Hi\u202e there\u200b,\r\n\n\n\nabout   the\tflat\u0007 ")).toBe("Hi there,\nabout the flat");
  expect(shownIntro("one\ntwo")).toBe("one\ntwo");
  expect(shownIntro("x".repeat(INTRO_MAX + 50)).length).toBe(INTRO_MAX);
});
